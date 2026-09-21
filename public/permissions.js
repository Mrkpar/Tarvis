/* ===== TARVIS PERMISSIONS ===== */

let tarvisPermissions = null;

const defaultPermissions = {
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
      console.error("PERMISSIONS: no user profile found");
      tarvisPermissions = { ...defaultPermissions };
      return false;
    }

    const data = snapshot.data();

    tarvisPermissions = {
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
