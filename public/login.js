const loginButton = document.querySelector(".login-button");
const loginEmail = document.getElementById("login-email");
const loginPassword = document.getElementById("login-password");
const loginError = document.getElementById("login-error");
const loginScreen = document.getElementById("login-screen");
const togglePassword = document.getElementById("toggle-password");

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