const { prepareSession } = require("./brev");

async function run() {
  const session = await prepareSession();
  console.log(session.message);
  console.log("Brev URL:", session.url);
  console.log("Browser profile:", session.profileDir);

  // Keep the browser open for manual authentication when this is run directly.
  if (require.main === module) {
    process.stdin.resume();
    process.stdin.once("data", async () => {
      await session.close();
      process.exit(0);
    });
  }

  return session;
}

if (require.main === module) {
  run().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { run };
