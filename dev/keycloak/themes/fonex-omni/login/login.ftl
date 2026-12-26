<!DOCTYPE html>
<html lang="${locale.currentLanguageTag!'en'}" dir="${(locale.currentLanguageTag?? && locale.currentLanguageTag == 'ar')?then('rtl', 'ltr')}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${msg("loginTitle")}</title>
  <link rel="icon" type="image/svg+xml" href="${url.resourcesPath}/img/favicon.svg" />
  <link rel="stylesheet" href="${url.resourcesPath}/css/fonex-login.css" />
</head>
<body class="fonex-login-body">
  <div class="fonex-login-wrapper">
    <div class="fonex-login-brand">
      <img src="${url.resourcesPath}/img/fonex-logo.svg" alt="Fonex Omni" />
    </div>

    <div class="fonex-login-card">
      <h1 class="fonex-login-title">${msg("loginTitle")}</h1>
      <p class="fonex-login-subtitle">${msg("signInWithEmail")}</p>

      <#if message?has_content && (message.type != 'warning' || !isAppInitiatedAction??)>
        <div class="fonex-alert" role="alert">${kcSanitize(message.summary)?no_esc}</div>
      </#if>

      <form id="kc-form-login" action="${url.loginAction}" method="post">
        <div class="fonex-field">
          <label for="username">${msg("emailLabel")}</label>
          <input
            id="username"
            name="username"
            type="email"
            class="fonex-input"
            dir="ltr"
            value="${(login.username!'')}"
            placeholder="${msg('emailPlaceholder')}"
            autocomplete="username"
            autofocus
            required
          />
        </div>

        <div class="fonex-field">
          <label for="password">${msg("passwordLabel")}</label>
          <div class="fonex-input-wrap">
            <input
              id="password"
              name="password"
              type="password"
              class="fonex-input"
              placeholder="${msg('passwordPlaceholder')}"
              autocomplete="current-password"
              required
            />
            <button
              type="button"
              class="fonex-password-toggle"
              aria-label="${msg('showPassword')}"
              data-show="${msg('showPassword')}"
              data-hide="${msg('hidePassword')}"
              onclick="var el=document.getElementById('password'); el.type = el.type === 'password' ? 'text' : 'password'; this.setAttribute('aria-label', el.type === 'password' ? this.dataset.show : this.dataset.hide);"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            </button>
          </div>
        </div>

        <div class="fonex-row-between">
          <#if realm.rememberMe && !usernameHidden??>
            <label class="fonex-checkbox">
              <input id="rememberMe" name="rememberMe" type="checkbox" <#if login.rememberMe??>checked</#if> />
              <span>${msg("rememberMe")}</span>
            </label>
          </#if>
          <#if realm.resetPasswordAllowed>
            <a class="fonex-link" href="${url.loginResetCredentialsUrl}">${msg("forgotPassword")}</a>
          </#if>
        </div>

        <input type="hidden" id="id-hidden-input" name="credentialId" <#if auth.selectedCredential?has_content>value="${auth.selectedCredential}"</#if>/>
        <button id="kc-login" class="fonex-submit" type="submit">${msg("doLogIn")}</button>
      </form>

      <#if realm.internationalizationEnabled && locale.supported?size gt 1>
        <div class="fonex-locale-bar">
          <#list locale.supported as l>
            <#if l.languageTag != locale.currentLanguageTag>
              <a class="fonex-link" href="${l.url}">${l.label}</a>
            </#if>
          </#list>
        </div>
      </#if>
    </div>
  </div>
</body>
</html>
