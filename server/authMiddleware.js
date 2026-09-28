const { admin, db } = require("./firebaseAdmin");

async function requireAuth(req, res, next) {

  try {

    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        error: "Authentication required."
      });
    }

    const idToken = authHeader.substring(7);

    const decodedToken = await admin.auth().verifyIdToken(idToken);

    req.user = decodedToken;

    next();

  } catch (error) {

    console.error("AUTH ERROR:", error.message);

    return res.status(401).json({
      error: "Invalid authentication token."
    });
  }
}


function requirePermission(permission) {

  return async (req, res, next) => {

    try {

      const snapshot = await db
        .collection("users")
        .doc(req.user.uid)
        .get();

      if (!snapshot.exists) {
        return res.status(403).json({
          error: "User profile not found."
        });
      }

      const data = snapshot.data();

      if (data[`permission.${permission}`] !== true) {
        return res.status(403).json({
          error: "Permission denied."
        });
      }

      next();

    } catch (error) {

      console.error("PERMISSION ERROR:", error);

      return res.status(500).json({
        error: "Could not verify permissions."
      });
    }
  };
}


function requireOwner(req, res, next) {
  (async () => {
    try {
      const snapshot = await db
        .collection("users")
        .doc(req.user.uid)
        .get();

      if (!snapshot.exists || snapshot.data()?.role !== "owner") {
        return res.status(403).json({
          error: "Owner permission required."
        });
      }

      next();
    } catch (error) {
      console.error("OWNER PERMISSION ERROR:", error);
      return res.status(500).json({
        error: "Could not verify owner permissions."
      });
    }
  })();
}


module.exports = {
  requireAuth,
  requirePermission,
  requireOwner
};
