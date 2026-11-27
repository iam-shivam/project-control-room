(() => {
  'use strict';

  const markup = `
    <div class="section-head cloud-heading">
      <div><h2>Cloud projects</h2><p>Save projects to your account and open them on another device.</p></div>
      <button type="button" class="btn btn-secondary" data-cloud-sign-out hidden>Sign out</button>
    </div>
    <div class="panel" data-cloud-access>
      <h3 data-cloud-access-title></h3>
      <p data-cloud-access-message role="status"></p>
      <button type="button" class="btn btn-primary" data-cloud-sign-in hidden>Sign in</button>
    </div>
    <div class="cols-2" data-cloud-workspace hidden>
      <form class="panel" aria-label="Create a cloud project">
        <h3>Create a cloud project</h3>
        <div class="formfield">
          <label class="label" for="cloud-title">Project name</label>
          <input class="field" id="cloud-title" name="title" maxlength="120" required>
        </div>
        <div class="formfield">
          <label class="label" for="cloud-description">Description</label>
          <textarea class="field" id="cloud-description" name="description" maxlength="1000" rows="3"></textarea>
        </div>
        <button type="submit" class="btn btn-primary">Save project</button>
        <p class="help-text" data-cloud-form-status role="status"></p>
      </form>
      <section class="panel" aria-labelledby="cloud-list-heading">
        <h3 id="cloud-list-heading">Saved projects</h3>
        <p class="help-text" data-cloud-list-status role="status"></p>
        <div data-cloud-project-list></div>
        <button type="button" class="btn btn-secondary" data-cloud-more hidden>Load more</button>
      </section>
    </div>`;

  function httpsUrl(value) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('Cloud endpoints must be HTTPS URLs.');
    }
    return url;
  }

  function create(settings = {}) {
    let auth;
    let projectsUrl;
    let accessError;
    let configurationError;
    let finishingSignIn = false;

    if (settings.apiUrl || settings.cognitoDomain || settings.clientId) {
      try {
        const apiUrl = httpsUrl(settings.apiUrl);
        const cognitoDomain = httpsUrl(settings.cognitoDomain);
        if (cognitoDomain.pathname !== '/' || !settings.clientId || !settings.scope) {
          throw new Error('Set the Cognito domain, app client ID and project scope.');
        }
        const callbackUrl = new URL(location.href);
        callbackUrl.search = '';
        callbackUrl.hash = '';
        if (callbackUrl.pathname.endsWith('/index.html')) {
          callbackUrl.pathname = callbackUrl.pathname.slice(0, -'index.html'.length);
        }
        if (!apiUrl.pathname.endsWith('/')) apiUrl.pathname += '/';
        projectsUrl = new URL('projects', apiUrl);
        auth = window.cloudAuth.create({
          apiUrl: apiUrl.href,
          cognitoDomain: cognitoDomain.origin,
          clientId: settings.clientId,
          scope: settings.scope,
          redirectUri: callbackUrl.href,
        });
      } catch (error) {
        configurationError = error.message;
      }
    }

    async function finishSignIn() {
      const query = new URLSearchParams(location.search);
      if (!auth || (!query.has('code') && !query.has('error'))) return false;

      finishingSignIn = true;
      try {
        return await auth.handleCallback();
      } catch (error) {
        accessError = error.message;
        return true;
      } finally {
        finishingSignIn = false;
      }
    }

    async function request(url, requestOptions = {}) {
      const accessToken = auth.getAccessToken();
      if (!accessToken) return { expired: true };

      const response = await fetch(url, {
        ...requestOptions,
        headers: { ...requestOptions.headers, Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
        cache: 'no-store',
      });
      if (response.status === 401) {
        auth.clearSession();
        return { expired: true };
      }

      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'The cloud service is unavailable. Try again.');
      return data;
    }

    function render(root) {
      root.innerHTML = markup;
      const access = root.querySelector('[data-cloud-access]');
      const accessTitle = root.querySelector('[data-cloud-access-title]');
      const accessMessage = root.querySelector('[data-cloud-access-message]');
      const signIn = root.querySelector('[data-cloud-sign-in]');
      const signOut = root.querySelector('[data-cloud-sign-out]');
      const workspace = root.querySelector('[data-cloud-workspace]');

      function showAccess(title, message, allowSignIn = false) {
        access.hidden = false;
        accessTitle.textContent = title;
        accessMessage.textContent = message;
        signIn.hidden = !allowSignIn;
        signOut.hidden = true;
        workspace.hidden = true;
      }

      if (finishingSignIn) {
        showAccess('Signing in', 'Connecting to your account…');
        return;
      }
      if (!auth) {
        const message = configurationError
          ? `Check cloud-config.js. ${configurationError}`
          : 'Connect the AWS backend in cloud-config.js to enable sign-in.';
        showAccess('Cloud setup required', message);
        return;
      }

      signIn.addEventListener('click', async () => {
        signIn.disabled = true;
        try {
          await auth.signIn();
        } catch (error) {
          accessMessage.textContent = error.message;
          signIn.disabled = false;
        }
      });
      signOut.addEventListener('click', () => {
        try {
          auth.signOut();
        } catch (error) {
          showAccess('Sign out', error.message, true);
        }
      });

      try {
        if (!auth.getAccessToken()) {
          showAccess('Sign in to your workspace', accessError || 'Use the account your workspace administrator invited.', true);
          return;
        }
      } catch (error) {
        showAccess('Cloud sign-in is unavailable', error.message);
        return;
      }

      access.hidden = true;
      workspace.hidden = false;
      signOut.hidden = false;

      const form = workspace.querySelector('form');
      const save = form.querySelector('button');
      const titleField = form.elements.namedItem('title');
      const descriptionField = form.elements.namedItem('description');
      const formStatus = root.querySelector('[data-cloud-form-status]');
      const listStatus = root.querySelector('[data-cloud-list-status]');
      const list = root.querySelector('[data-cloud-project-list]');
      const more = root.querySelector('[data-cloud-more]');
      const renderedProjects = new Set();
      let nextCursor;
      let pendingProject;
      let loading = false;

      function addProject(project, newest = false) {
        if (renderedProjects.has(project.id)) return;
        renderedProjects.add(project.id);
        const entry = document.createElement('article');
        entry.className = 'cloud-project';
        const title = document.createElement('h4');
        title.textContent = project.title;
        entry.append(title);
        if (project.description) {
          const description = document.createElement('p');
          description.textContent = project.description;
          entry.append(description);
        }
        if (newest) list.prepend(entry);
        else list.append(entry);
      }

      function sessionExpired() {
        list.replaceChildren();
        form.reset();
        pendingProject = undefined;
        accessError = 'Your session expired. Sign in again to open your projects.';
        showAccess('Sign in to your workspace', accessError, true);
      }

      async function loadProjects() {
        if (loading) return;
        loading = true;
        more.hidden = true;
        listStatus.textContent = 'Loading projects…';

        try {
          const url = new URL(projectsUrl);
          if (nextCursor) url.searchParams.set('cursor', nextCursor);
          const data = await request(url);
          if (!root.isConnected || workspace.hidden) return;
          if (data.expired) {
            sessionExpired();
            return;
          }
          if (!Array.isArray(data.projects)) throw new Error('The cloud service returned an invalid project list.');
          data.projects.forEach(project => addProject(project));
          nextCursor = data.nextCursor;
          more.textContent = 'Load more';
          more.hidden = !nextCursor;
          listStatus.textContent = list.childElementCount ? '' : 'No cloud projects yet.';
        } catch (error) {
          listStatus.textContent = `Could not load projects. ${error.message}`;
          more.textContent = 'Retry';
          more.hidden = false;
        } finally {
          loading = false;
        }
      }

      more.addEventListener('click', loadProjects);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (save.disabled) return;
        const title = titleField.value.trim();
        const description = descriptionField.value.trim();
        if (!title) {
          formStatus.textContent = 'Enter a project name.';
          titleField.focus();
          return;
        }
        if (pendingProject?.title !== title || pendingProject.description !== description) {
          pendingProject = { id: crypto.randomUUID(), title, description };
        }
        save.disabled = titleField.disabled = descriptionField.disabled = true;
        formStatus.textContent = 'Saving project…';
        try {
          const data = await request(projectsUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(pendingProject),
          });
          if (!root.isConnected || workspace.hidden) return;
          if (data.expired) {
            sessionExpired();
            return;
          }
          if (!data.project?.id) throw new Error('The cloud service returned an invalid project.');
          addProject(data.project, true);
          pendingProject = undefined;
          form.reset();
          if (!loading) listStatus.textContent = '';
          formStatus.textContent = 'Project saved.';
        } catch (error) {
          formStatus.textContent = `Could not save the project. ${error.message}`;
        } finally {
          save.disabled = titleField.disabled = descriptionField.disabled = false;
        }
      });

      void loadProjects();
    }

    return { finishSignIn, render };
  }

  window.cloudProjects = { create };
})();
