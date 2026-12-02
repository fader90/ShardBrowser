(() => {
  const visible = selector => [...document.querySelectorAll(selector)].some(el => el.getClientRects().length > 0);
  let login = "unsupported", evidence = "", platform = location.hostname;
  if (location.hostname === "web.whatsapp.com") {
    try {
      const prefs = typeof require === "function" ? require("WAWebUserPrefsMultiDevice") : null;
      const registered = prefs?.isRegistered?.();
      if (registered === true) { login = "loggedIn"; evidence = "WhatsApp registered session"; }
      if (registered === false) { login = "loggedOut"; evidence = "WhatsApp unregistered session"; }
    } catch {}
    if (login === "unsupported" && visible('[data-ref],canvas[aria-label*="Scan"],canvas[aria-label*="扫描"]')) { login="loggedOut"; evidence="QR linking screen"; }
    if (login === "unsupported" && visible('#pane-side,[data-testid="chat-list"]')) { login="loggedIn"; evidence="WhatsApp chat list"; }
  } else {
    const signedIn = {
      "www.instagram.com": 'a[href="/direct/inbox/"]',
      "www.facebook.com": '[aria-label="Your profile"],[aria-label="你的个人主页"]',
      "x.com": '[data-testid="SideNav_AccountSwitcher_Button"]',
      "web.telegram.org": '.chatlist,.ChatList',
      "accounts.google.com": 'a[href*="SignOutOptions"]',
    }[location.hostname];
    if (signedIn && visible(signedIn)) { login="loggedIn"; evidence="Authenticated site navigation"; }
    else if (visible('input[type="password"]')) { login="loggedOut"; evidence="Visible password form"; }
    else if (visible('input[autocomplete="one-time-code"],iframe[src*="recaptcha"][title*="challenge"],iframe[src*="hcaptcha"]')) { login="challenge"; evidence="Visible verification challenge"; }
  }
  return {
    url:location.href,title:document.title,platform,login,evidence,measuredAt:Date.now(),
    userAgent:navigator.userAgent,browserVersion:navigator.userAgent.match(/(?:Chrome|Chromium)\/([\d.]+)/)?.[1] ?? "",
    os:navigator.userAgentData?.platform ?? navigator.platform,languages:[...navigator.languages],
    timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,localTime:new Date().toLocaleString(),
    screen:{width:screen.width,height:screen.height,dpr:devicePixelRatio},
    hardwareConcurrency:navigator.hardwareConcurrency,deviceMemory:navigator.deviceMemory ?? null,
    online:navigator.onLine,
  };
})()
