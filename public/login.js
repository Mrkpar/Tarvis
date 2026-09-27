const loginButton = document.querySelector(".login-button");
const loginEmail = document.getElementById("login-email");
const loginPassword = document.getElementById("login-password");
const loginError = document.getElementById("login-error");
const loginScreen = document.getElementById("login-screen");
const togglePassword = document.getElementById("toggle-password");
const showRegisterButton = document.getElementById("show-register-button");
const showLoginButton = document.getElementById("show-login-button");
const registerButton = document.getElementById("register-button");
const registerForm = document.getElementById("register-form");
const loginForm = document.getElementById("login-form");
const registerEmail = document.getElementById("register-email");
const registerPassword = document.getElementById("register-password");
const registerPasswordConfirm = document.getElementById("register-password-confirm");
const registerError = document.getElementById("register-error");

function showRegister() {
  if (loginForm) loginForm.style.display = "none";
  if (registerForm) registerForm.style.display = "block";
  if (loginError) loginError.textContent = "";
}

function showLogin() {
  if (registerForm) registerForm.style.display = "none";
  if (loginForm) loginForm.style.display = "block";
  if (registerError) registerError.textContent = "";
}

console.log("TARVIS LOGIN JS LOADED");


auth.onAuthStateChanged(async (user) => {

  console.log("AUTH STATE:", user ? "SIGNED IN" : "SIGNED OUT");

  if (!user) {
    tarvisPermissions = null;
    loginScreen.style.display = "flex";
    return;
  }

  console.log("LOADING USER PERMISSIONS...");

  const permissionsLoaded = await loadPermissions(user);

  if (!permissionsLoaded) {
    console.error("LOGIN BLOCKED: permissions could not be loaded.");

    loginError.textContent =
      "Account permissions could not be loaded.";

    await auth.signOut();
    return;
  }

  console.log("USER PERMISSIONS READY");

  loginScreen.style.display = "none";

  if (typeof applyPermissionsToUI === "function") {
    applyPermissionsToUI();
  }
});


loginButton.addEventListener("click", async () => {

  console.log("LOGIN BUTTON CLICKED");

  loginError.textContent = "Signing in...";

  try {

    await auth.signInWithEmailAndPassword(
      loginEmail.value.trim(),
      loginPassword.value
    );

    console.log("LOGIN SUCCESS");

    loginError.textContent = "";

  } catch (error) {

    console.error("LOGIN ERROR:", error);

    loginError.textContent =
      "Invalid email or password.";
  }
});


togglePassword.addEventListener("click", () => {

  const showing = loginPassword.type === "text";

  loginPassword.type = showing ? "password" : "text";

  togglePassword.textContent =
    showing ? "👁" : "🙈";
});

showRegisterButton?.addEventListener("click", showRegister);
showLoginButton?.addEventListener("click", showLogin);

registerButton?.addEventListener("click", async () => {
  const email = registerEmail.value.trim();
  const password = registerPassword.value;
  const confirmation = registerPasswordConfirm.value;

  registerError.textContent = "";

  if (!email || !password || !confirmation) {
    registerError.textContent = "Please fill in all fields.";
    return;
  }

  if (password !== confirmation) {
    registerError.textContent = "Passwords do not match.";
    return;
  }

  registerButton.disabled = true;
  registerError.textContent = "Creating account...";

  try {
    const credential = await auth.createUserWithEmailAndPassword(email, password);
    const token = await credential.user.getIdToken();

    const response = await fetch(API_BASE_URL + "/auth/profile", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token
      }
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Could not create your Tarvis profile.");
    }

    registerError.textContent =
      "Account created. Your Tarvis access is waiting for the owner to grant permissions.";
  } catch (error) {
    console.error("REGISTRATION ERROR:", error);
    registerError.textContent =
      error.code === "auth/email-already-in-use"
        ? "An account with that email already exists."
        : error.code === "auth/weak-password"
          ? "Password is too weak."
          : error.message || "Registration failed.";
    registerButton.disabled = false;
    return;
  }

  registerButton.disabled = false;
});
