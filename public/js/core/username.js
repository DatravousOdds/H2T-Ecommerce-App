export const takenMessage = "That username is taken. Try another one.";

export function usernameErrorMessage(username) {
  if (!username) return "Username is required";
  if (username.length > 64) return "Use 64 characters or fewer.";
  if (/[\s@<>"'\p{Cc}\p{Cf}]/u.test(username.normalize("NFKC"))) {
    return "Choose a username without spaces, @, angle brackets or quotes.";
  }
  return "";
}

export async function usernameAvailable(username, user) {
  const headers = { "Content-Type": "application/json" };
  if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  const response = await fetch(user ? "/api/profile/username/available" : "/api/username/available", {
    method: "POST",
    headers,
    body: JSON.stringify({ username })
  });
  if (!response.ok) throw new Error("Username check failed");
  return (await response.json()).available === true;
}

// A save, cancel or new keystroke supersedes any outstanding response.
export function bindUsernameCheck(input, hint, getUser) {
  const initialHint = hint.textContent;
  const field = input.closest(".username-field");
  let timer;
  let version = 0;

  function feedback(message = initialHint, state = "") {
    clearTimeout(timer);
    ++version;
    hint.textContent = message;
    hint.dataset.state = state;
    field.dataset.state = state;
    input.setAttribute("aria-invalid", String(state === "error"));
  }

  input.addEventListener("input", () => {
    input.classList.remove("input-error");
    hint.classList.remove("error-msg");
    const raw = input.value.trim();
    if (!raw && !getUser) return feedback();
    const username = raw.replace(/^@/, "");
    const error = usernameErrorMessage(username);
    if (error) return feedback(error, "error");
    feedback("Checking availability…", "checking");
    const request = version;
    timer = setTimeout(async () => {
      try {
        const available = await usernameAvailable(username, getUser?.());
        if (request !== version) return;
        feedback(available ? "Username available" : takenMessage, available ? "available" : "error");
      } catch {
        if (request === version) feedback("We'll check availability when you submit.");
      }
    }, 250);
  });

  return feedback;
}

export async function saveIdentity(user, fields) {
  const token = await user.getIdToken();
  const response = await fetch("/api/profile/identity", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(fields)
  });
  const result = await response.json();
  if (!response.ok || !result.success) {
    const error = new Error("Profile save failed");
    error.code = result.error;
    throw error;
  }
}
