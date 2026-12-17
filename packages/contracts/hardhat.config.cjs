require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
const { subtask } = require("hardhat/config");
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");

// Use exactly the same pinned compiler as the standalone runtime build.
// No remote compiler cache or network dependency after the locked install.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD).setAction(async ({ solcVersion }) => {
  const longVersion = require("solc").version();
  if (solcVersion !== "0.8.24" || !longVersion.startsWith(solcVersion + "+")) {
    throw new Error("Expected locked solc 0.8.24");
  }
  return { compilerPath: require.resolve("solc/soljson.js"), isSolcJs: true, version: solcVersion, longVersion };
});
const fs = require("fs");
const path = require("path");

const allowXlayer = process.env.COMMIT_ALLOW_XLAYER === "1";

function xlayerAccounts() {
  if (process.env.DEPLOYER_KEY) return [process.env.DEPLOYER_KEY];
  const dest = path.resolve(__dirname, "../../.local/xlayer-wallets.json");
  try {
    const w = JSON.parse(fs.readFileSync(dest, "utf8"));
    if (w?.deployer?.privateKey) return [w.deployer.privateKey];
  } catch {}
  return [];
}

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun", viaIR: true },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
  networks: {
    hardhat: { chainId: 31337 },
    localhost: { url: "http://127.0.0.1:8545", chainId: 31337 },
    ...(allowXlayer
      ? {
          xlayerTest: {
            url: process.env.XLAYER_TESTNET_RPC || "https://testrpc.xlayer.tech/terigon",
            chainId: 1952,
            accounts: xlayerAccounts(),
          },
        }
      : {}),
  },
};
