import hre from "hardhat";

async function main() {
  const contract = await hre.viem.deployContract("BudgetVault");

  console.log("Deployed to:", contract.address);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});