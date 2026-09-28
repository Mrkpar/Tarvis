/* ===== TARVIS PERMISSIONS ===== */

let tarvisPermissions = null;

const defaultPermissions = {
  owner: false,
  chat: false,
  gate: false,
  lights: false,
  settings: false,
  users: false
};

async function loadPermissions(user) {

  tarvisPermissions = null;

  if (!user) {
    console.log("PERMISSIONS: signed out");
    return false;
  }

  try {

    const snapshot = await db
      .collection("users")
      .doc(user.uid)
      .get();

    if (!snapshot.exists) {
      console.warn("PERMISSIONS: no profile found; requesting the server to create a zero-permission member profile.");

      const token = await user.getIdToken();
      const response = await fetch(API_BASE_URL + "/auth/profile", {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + token,
          "Content-Type": "application/json"
        }
      });

      if (!response.ok) {
        throw new Error("Could not create the user profile.");
      }

      const createdSnapshot = await db
        .collection("users")
        .doc(user.uid)
        .get();

      if (!createdSnapshot.exists) {
        throw new Error("User profile was not created.");
      }

      tarvisPermissions = { ...defaultPermissions };
      return true;
    }

    const data = snapshot.data();

    tarvisPermissions = {
      owner: data.role === "owner",
      chat: data["permission.chat"] === true,
      gate: data["permission.gate"] === true,
      lights: data["permission.lights"] === true,
      settings: data["permission.settings"] === true,
      users: data["permission.users"] === true
    };

    console.log("PERMISSIONS LOADED:", tarvisPermissions);

    return true;

  } catch (error) {

    console.error("PERMISSIONS ERROR:", error);

    tarvisPermissions = { ...defaultPermissions };

    return false;
  }
}

function hasPermission(permission) {

  return tarvisPermissions !== null
    && tarvisPermissions[permission] === true;
}
