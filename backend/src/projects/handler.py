"""HTTP API handler for owner-isolated Project Control Room projects."""

from __future__ import annotations

import base64
import binascii
import json
import logging
import os
import uuid
from datetime import datetime, timezone
from typing import Any

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError


LOGGER = logging.getLogger()
LOGGER.setLevel(logging.INFO)

DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 100
MAX_CURSOR_LENGTH = 2048
MAX_BODY_BYTES = 16_384

_TABLE = None


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Route authenticated HTTP API v2 requests."""
    claims = (
        event.get("requestContext", {})
        .get("authorizer", {})
        .get("jwt", {})
        .get("claims", {})
    )
    owner_id = claims.get("sub") if isinstance(claims, dict) else None
    token_use = claims.get("token_use") if isinstance(claims, dict) else None

    if token_use != "access" or not isinstance(owner_id, str) or not owner_id.strip():
        return _response(401, {"message": "A valid access token is required."})

    route_key = event.get("routeKey")
    http_context = event.get("requestContext", {}).get("http", {})
    method = str(http_context.get("method") or "").upper()
    path = event.get("rawPath") or http_context.get("path")

    if route_key == "GET /projects" or (method == "GET" and path == "/projects"):
        return _list_projects(event, owner_id)
    if route_key == "POST /projects" or (method == "POST" and path == "/projects"):
        return _create_project(event, owner_id)

    return _response(404, {"message": "Route not found."})


def _list_projects(event: dict[str, Any], owner_id: str) -> dict[str, Any]:
    query = event.get("queryStringParameters") or {}
    if not isinstance(query, dict):
        return _response(400, {"message": "Invalid query parameters."})

    try:
        limit = _parse_limit(query.get("limit"))
        exclusive_start_key = _decode_cursor(query.get("cursor"), owner_id)
    except ValueError as exc:
        return _response(400, {"message": str(exc)})

    request: dict[str, Any] = {
        "KeyConditionExpression": Key("ownerId").eq(owner_id),
        "Limit": limit,
        "ConsistentRead": True,
        "ProjectionExpression": "#pid, #title, #description, #created",
        "ExpressionAttributeNames": {
            "#pid": "projectId",
            "#title": "title",
            "#description": "description",
            "#created": "createdAt",
        },
    }
    if exclusive_start_key is not None:
        request["ExclusiveStartKey"] = exclusive_start_key

    try:
        result = _table().query(**request)
    except ClientError:
        LOGGER.exception("DynamoDB query failed")
        return _response(500, {"message": "Unable to load projects."})

    projects = [_public_project(item) for item in result.get("Items", [])]
    payload: dict[str, Any] = {"projects": projects}
    last_key = result.get("LastEvaluatedKey")
    if isinstance(last_key, dict) and last_key.get("ownerId") == owner_id:
        payload["nextCursor"] = _encode_cursor(last_key)

    return _response(200, payload)


def _create_project(event: dict[str, Any], owner_id: str) -> dict[str, Any]:
    try:
        body = _parse_json_body(event)
        title, description, requested_id = _validate_project(body)
    except ValueError as exc:
        return _response(400, {"message": str(exc)})

    project_id = requested_id or str(uuid.uuid4())
    attempts = 1 if requested_id else 3

    for _ in range(attempts):
        item = {
            "ownerId": owner_id,
            "projectId": project_id,
            "title": title,
            "description": description,
            "createdAt": _utc_now(),
        }
        try:
            _table().put_item(
                Item=item,
                ConditionExpression=(
                    "attribute_not_exists(ownerId) AND attribute_not_exists(projectId)"
                ),
                ReturnValuesOnConditionCheckFailure="ALL_OLD",
            )
            return _response(201, {"project": _public_project(item)})
        except ClientError as exc:
            error_code = exc.response.get("Error", {}).get("Code")
            if error_code != "ConditionalCheckFailedException":
                LOGGER.exception("DynamoDB put failed")
                return _response(500, {"message": "Unable to create project."})

            if requested_id:
                existing = _existing_item(exc, owner_id, requested_id)
                if existing and (
                    existing.get("title") == title
                    and existing.get("description", "") == description
                ):
                    return _response(201, {"project": _public_project(existing)})
                return _response(
                    409,
                    {"message": "Project id already exists with different content."},
                )

            project_id = str(uuid.uuid4())

    LOGGER.error("Unable to allocate a unique project id after retries")
    return _response(500, {"message": "Unable to create project."})


def _existing_item(
    conditional_error: ClientError, owner_id: str, project_id: str
) -> dict[str, Any] | None:
    item = conditional_error.response.get("Item")
    if isinstance(item, dict) and isinstance(item.get("projectId"), str):
        return item

    try:
        result = _table().get_item(
            Key={"ownerId": owner_id, "projectId": project_id},
            ConsistentRead=True,
        )
    except ClientError:
        LOGGER.exception("DynamoDB read after create conflict failed")
        return None
    existing = result.get("Item")
    return existing if isinstance(existing, dict) else None


def _parse_json_body(event: dict[str, Any]) -> dict[str, Any]:
    raw_body = event.get("body")
    if not isinstance(raw_body, str) or not raw_body:
        raise ValueError("Request body must be a JSON object.")

    try:
        if event.get("isBase64Encoded"):
            decoded = base64.b64decode(raw_body, validate=True)
        else:
            decoded = raw_body.encode("utf-8")
    except (ValueError, binascii.Error, UnicodeEncodeError) as exc:
        raise ValueError("Request body is not valid encoding.") from exc

    if len(decoded) > MAX_BODY_BYTES:
        raise ValueError("Request body is too large.")

    try:
        payload = json.loads(decoded.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("Request body must contain valid JSON.") from exc
    if not isinstance(payload, dict):
        raise ValueError("Request body must be a JSON object.")
    return payload


def _validate_project(body: dict[str, Any]) -> tuple[str, str, str | None]:
    title_value = body.get("title")
    if not isinstance(title_value, str):
        raise ValueError("title is required and must be a string.")
    title = title_value.strip()
    if not title:
        raise ValueError("title is required.")
    if len(title) > 120:
        raise ValueError("title must be 120 characters or fewer.")

    description_value = body.get("description", "")
    if not isinstance(description_value, str):
        raise ValueError("description must be a string.")
    description = description_value.strip()
    if len(description) > 1000:
        raise ValueError("description must be 1000 characters or fewer.")

    project_id_value = body.get("id")
    if project_id_value is None:
        project_id = None
    elif not isinstance(project_id_value, str):
        raise ValueError("id must be a UUIDv4 string.")
    else:
        candidate = project_id_value.strip()
        try:
            parsed = uuid.UUID(candidate)
        except (ValueError, AttributeError) as exc:
            raise ValueError("id must be a UUIDv4 string.") from exc
        if parsed.version != 4 or str(parsed) != candidate.lower():
            raise ValueError("id must be a canonical UUIDv4 string.")
        project_id = str(parsed)

    return title, description, project_id


def _parse_limit(value: Any) -> int:
    if value is None or value == "":
        return DEFAULT_PAGE_SIZE
    if not isinstance(value, str) or not value.isdigit():
        raise ValueError(f"limit must be an integer from 1 to {MAX_PAGE_SIZE}.")
    limit = int(value)
    if limit < 1 or limit > MAX_PAGE_SIZE:
        raise ValueError(f"limit must be an integer from 1 to {MAX_PAGE_SIZE}.")
    return limit


def _decode_cursor(value: Any, owner_id: str) -> dict[str, str] | None:
    if value is None or value == "":
        return None
    if not isinstance(value, str) or len(value) > MAX_CURSOR_LENGTH:
        raise ValueError("cursor is invalid.")

    try:
        padded = value + ("=" * (-len(value) % 4))
        raw = base64.b64decode(padded, altchars=b"-_", validate=True)
        payload = json.loads(raw.decode("utf-8"))
    except (ValueError, binascii.Error, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("cursor is invalid.") from exc

    if not isinstance(payload, dict) or payload.get("v") != 1:
        raise ValueError("cursor is invalid.")
    project_id = payload.get("id")
    if not isinstance(project_id, str):
        raise ValueError("cursor is invalid.")
    try:
        parsed = uuid.UUID(project_id)
    except (ValueError, AttributeError) as exc:
        raise ValueError("cursor is invalid.") from exc
    if parsed.version != 4 or str(parsed) != project_id.lower():
        raise ValueError("cursor is invalid.")

    return {"ownerId": owner_id, "projectId": str(parsed)}


def _encode_cursor(last_key: dict[str, Any]) -> str:
    payload = json.dumps(
        {"v": 1, "id": last_key["projectId"]},
        separators=(",", ":"),
    ).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")


def _public_project(item: dict[str, Any]) -> dict[str, str]:
    return {
        "id": str(item["projectId"]),
        "title": str(item["title"]),
        "description": str(item.get("description", "")),
        "createdAt": str(item["createdAt"]),
    }


def _utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def _table():
    global _TABLE
    if _TABLE is None:
        table_name = os.environ.get("PROJECTS_TABLE_NAME")
        if not table_name:
            raise RuntimeError("PROJECTS_TABLE_NAME is not configured")
        _TABLE = boto3.resource("dynamodb").Table(table_name)
    return _TABLE


def _response(status_code: int, payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": {"Content-Type": "application/json; charset=utf-8"},
        "body": json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
    }
