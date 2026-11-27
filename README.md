# Project Control Room

A visual, local-first website for organizing **any project** in one place: checklists, attachments, working notes, helpful links, and a built-in AWS operations playbook.

The local workspace needs only a browser. An optional AWS backend adds private cloud projects you can open from another device. The frontend works on GitHub Pages without a build step.

![Project Control Room dashboard](assets/dashboard-preview.png)

## Get started in one minute

1. Clone the repository or extract its ZIP.
2. Open `index.html` in your browser. For consistent uploaded-file storage, start a local web server from the project folder.

   ```bash
   cd project-control-room
   python -m http.server 8000
   ```

3. Visit `http://localhost:8000/`.
4. Open **AWS · AutoBot Operations** or click **New project** to add your own.

## What you can do

- Create AWS, software, learning/research, or blank projects.
- Add and check off project tasks, split into custom groups/phases.
- Add project files, including images, PDFs, code, Office documents, Markdown and ZIP files (up to 12 MB each).
- Preview images, PDFs, Markdown/text, JSON, and CSV files; download others.
- Keep local project notes and useful HTTPS links.
- Export **local projects and attachments** to a portable JSON backup and restore it on another browser or device.
- Read the AWS Control Room guide with documentation links, visual diagrams, checklists, and cost-safety concepts.
- Sign in to **Cloud projects** to create and view cloud projects by title and description once you configure AWS.

## GitHub Pages deployment (no build step)

1. Create a **new repository** at https://github.com/new. Suggested name: `project-control-room`. **Do not use your live application's repo.**
2. Upload the **contents of this folder**, so `index.html` is at the repository root. Alternatively push via Git:

   ```bash
   git init
   git add .
   git commit -m "Initial visual project workspace"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/project-control-room.git
   git push -u origin main
   ```

3. Open your repo **Settings → Pages → Build and deployment**.
4. Choose **Deploy from a branch** → `main` → `/(root)` → **Save**.
5. Your site will typically appear at `https://YOUR-USERNAME.github.io/project-control-room/` after GitHub finishes publishing. GitHub Pages may take a few minutes to build.

Official GitHub documentation: https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site

## Optional AWS setup for Cloud projects

The backend uses Amazon Cognito for sign-in, API Gateway and Lambda for the projects API, and DynamoDB for storage. Each account gets its own project list. The deployment creates resources that can incur AWS charges.

1. Install the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), the [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html), and Python 3.13. Sign in to the AWS account you want to use for this stack.
2. From the repository root, build and deploy the backend.

   ```sh
   cd backend
   sam build
   sam deploy --guided
   ```

   At the prompts, choose a stack name such as `project-control-room-dev` and enter an available lowercase `CognitoDomainPrefix`. Review the changeset and allow SAM to create the Lambda IAM role. The default `SiteUrl` is `https://iam-shivam.github.io/project-control-room/` and `SiteOrigin` is `https://iam-shivam.github.io`. If you use another host, set `SiteUrl` to the full page folder URL including the final slash, and `SiteOrigin` to the scheme and host (and port, if applicable). The template also allows `http://localhost:8000/` for local testing. [SAM deployment reference](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-cli-command-reference-sam-deploy.html)

3. Use the `ApiUrl`, `CognitoDomain`, and `ClientId` stack outputs to fill in `cloud-config.js` at the repository root. These are public client settings. Keep AWS credentials and tokens out of the file.

   ```js
   window.PROJECT_CONTROL_ROOM_CLOUD = {
     apiUrl: 'API_URL_OUTPUT',
     cognitoDomain: 'COGNITO_DOMAIN_OUTPUT',
     clientId: 'CLIENT_ID_OUTPUT',
     scope: 'projects/access',
   };
   ```

4. Invite yourself using the `UserPoolId` output and a real email address. Run the command with the same AWS profile and region used for the stack.

   ```sh
   aws cognito-idp admin-create-user --user-pool-id USER_POOL_ID --username you@example.com --user-attributes Name=email,Value=you@example.com --desired-delivery-mediums EMAIL
   ```

   Cognito emails a temporary password and prompts you to choose a permanent password the first time you sign in. [Create a Cognito user](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/admin-create-user.html)

5. Start the local web server from the repository root with `python -m http.server 8000` and open `http://localhost:8000/`. In **Cloud projects**, sign in, create a sample project, and sign in with the same account in a second browser or private window. Confirm that the project appears there. Use a separate invited account to check that it has its own list.

For GitHub Pages, publish the configured `cloud-config.js` with the frontend and sign in from the registered `SiteUrl`.

For a disposable deployment, note the DynamoDB table name under **CloudFormation → your stack → Resources**. Run `sam delete --stack-name project-control-room-dev` with your actual stack name and region to remove the stack. CloudFormation retains the DynamoDB table and its project records. The retained table can still incur storage charges. Delete it separately only if you intend to permanently discard its records. [SAM cleanup reference](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-cli-command-reference-sam-delete.html) · [CloudFormation retention](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)

## Privacy, security and limits

The local workspace saves project data in the browser.

- Project metadata/tasks/notes/links: browser **localStorage**.
- Uploaded file blobs: browser **IndexedDB**.
- Export creates a JSON file containing the saved files as base64 attachments.
- Browser data may disappear when you clear site data or use private browsing. **Export backups frequently.**
- Move a local backup between devices to restore local projects, notes, milestones, links, and files.
- **Cloud projects** saves only the title and description you submit there, along with project metadata. Local projects, tasks, notes, links, and files stay in the local workspace. Cloud projects are separate from the browser backup.
- GitHub Pages websites are public, including when hosted from private source repos in supported plans. Never commit passwords, AWS keys, account numbers, invoices, `.env`, or sensitive correspondence to your repository.
- The included AWS guide is a privacy-sanitized sample. It never accesses your AWS account. Confirm important actions in the live AWS console. Make a verified database backup before terminating RDS.

## Files

- `index.html` — Main dashboard and dialogs.
- `styles.css` — Responsive styling.
- `app.js` — Local persistence, project management, tasks, file uploads and backup import/export.
- `cloud-config.js` — Public settings for the optional cloud workspace.
- `cloud-auth.js` — Cognito sign-in for the browser.
- `cloud-projects.js` — Cloud projects screen and API calls.
- `backend/template.yaml` — AWS SAM infrastructure and permissions for cloud projects.
- `backend/src/projects/handler.py` — Create and list projects for the authenticated user.
- `guides/aws.html` — Static detailed AWS operations playbook, with separate local checklist storage.
- `assets/icon.svg` — Site icon.

## Updating this website

The frontend uses standard HTML, CSS, and JavaScript. GitHub Pages publishes frontend changes pushed to `main` once Pages is enabled. For backend changes, run `sam build` and `sam deploy` from `backend/` using the configured stack.

## Disclaimer

This is an independent educational workspace, not an AWS tool. A checklist cannot confirm that AWS resources have stopped accruing charges. Verify in AWS Billing/Cost Explorer and with Support.
