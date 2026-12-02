function(account) {
  if (location.origin !== account.origin) return { status:"originMismatch" };
  if (document.querySelector('input[autocomplete="one-time-code"]')) return { status:"verificationRequired" };
  const visible = el => el.getClientRects().length && !el.disabled && !el.readOnly;
  const password = [...document.querySelectorAll('input[type="password"]')].find(visible);
  const username = [...document.querySelectorAll('input[autocomplete="username"],input[type="email"],input[name="email"],input[name="username"],input[name="identifier"],input[name="login"],input[type="tel"]')].find(visible);
  const fill = (input,value) => {
    if (!input || !value || input.value) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,value);
    input.dispatchEvent(new Event("input",{bubbles:true})); input.dispatchEvent(new Event("change",{bubbles:true})); return true;
  };
  const a = fill(username,account.username), b = fill(password,account.password);
  if (!a && !b) return { status:password || username ? "alreadyFilled" : "noLoginForm" };
  // Submit only the form containing the filled password. Multi-step username
  // pages stay visible for confirmation; challenges are never auto-completed.
  if (password && b && password.form) {
    const form = password.form;
    if (form.method.toLowerCase() !== "post") return { status:"filled" };
    if (form.action && new URL(form.action,location.href).origin !== account.origin) return { status:"filled" };
    if (form.checkValidity()) { form.requestSubmit(); return { status:"submitted" }; }
  }
  return { status:"filled" };
}
