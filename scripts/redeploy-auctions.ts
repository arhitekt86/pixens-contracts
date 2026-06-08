// Redeploy PixensAuctions only — round 26 (2026-05-09) testnet QA hot-fix.
//
// Why: contract requires durationSeconds >= 3600 (1h) which makes settle()
// lifecycle untestable in a single QA session. New constant is 60 (1m) so
// auctions can run for 5min and settle inside the testing window.
//
// Mainnet: REVERT the constant to 3600 in PixensAuctions.sol BEFORE shipping.
// This script is deliberately scoped to testnet redeploy only.
//
// What this does:
//   1. Deploy fresh PixensAuctions with the new constant
//   2. Re-allow each NFT collection (Genesis, Pets, Eggs) on the new contract
//      (allowance is per-contract — old auctions allowance is on a different
//       address that will be left orphan)
//   3. Update contracts/deployments/bscTestnet.json with the new address
//   4. Copy the updated json + ABI to frontend so dist build picks it up
//   5. Print the verify command
//
// Run from contracts/ workspace:
//   pnpm hardhat run scripts/redeploy-auctions.ts --network bscTestnet
//
// Post-run:
//   - npx hardhat verify --network bscTestnet <new_addr> <feeRecipient>
//   - cd ../frontend && pnpm build
//   - upload dist/ to Cloudflare

import { ethers } from 'hardhat';
import * as fs from 'fs';
import * as path from 'path';

async function main() {
  const [signer] = await ethers.getSigners();
  console.log('Deployer:', signer.address);

  const deploymentsPath = path.resolve(__dirname, '../deployments/bscTestnet.json');
  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, 'utf8'));
  const feeRecipient = deployments.config.feeRecipient as string;
  const genesis = deployments.contracts.PixensGenesis.address as string;
  const pets = deployments.contracts.PixensPets.address as string;
  const eggs = deployments.contracts.PixensEggs.address as string;
  console.log('Reusing existing collections:');
  console.log('  Genesis:', genesis);
  console.log('  Pets:   ', pets);
  console.log('  Eggs:   ', eggs);

  // 1. Deploy fresh PixensAuctions
  console.log('\nDeploying PixensAuctions (60s min duration)...');
  const PixensAuctions = await ethers.getContractFactory('PixensAuctions');
  const auctions = await PixensAuctions.deploy(feeRecipient);
  await auctions.waitForDeployment();
  const newAddr = await auctions.getAddress();
  console.log('✓ PixensAuctions deployed at', newAddr);

  // 2. Re-allow each collection
  console.log('\nGranting collection allowances on new auctions contract...');
  await (await auctions.setCollectionAllowed(genesis, true)).wait();
  console.log('  ✓ Genesis allowed');
  await (await auctions.setCollectionAllowed(pets, true)).wait();
  console.log('  ✓ Pets allowed');
  await (await auctions.setCollectionAllowed(eggs, true)).wait();
  console.log('  ✓ Eggs allowed');

  // 3. Update deployments json
  const oldAddr = deployments.contracts.PixensAuctions.address;
  deployments.contracts.PixensAuctions.address = newAddr;
  deployments.contracts.PixensAuctions.args = [feeRecipient];
  // Add a comment trail for audit
  deployments.notes = deployments.notes || {};
  deployments.notes.auctionsRedeployedAt = new Date().toISOString();
  deployments.notes.auctionsPreviousAddress = oldAddr;
  deployments.notes.auctionsRedeployReason = 'Round 26 testnet QA — lowered min duration 1h → 60s for settle() lifecycle testing';
  fs.writeFileSync(deploymentsPath, JSON.stringify(deployments, null, 2));
  console.log('\n✓ Updated', deploymentsPath);

  // 4. Mirror to frontend
  const feAddrPath = path.resolve(__dirname, '../../frontend/src/contracts/addresses.json');
  fs.writeFileSync(feAddrPath, JSON.stringify(deployments, null, 2));
  console.log('✓ Mirrored to', feAddrPath);

  // ABI is unchanged (only a require message + constant changed) but copy to be safe
  const auctionsArtifact = JSON.parse(fs.readFileSync(
    path.resolve(__dirname, '../artifacts/contracts/PixensAuctions.sol/PixensAuctions.json'),
    'utf8',
  ));
  const feAbiPath = path.resolve(__dirname, '../../frontend/src/contracts/abis/PixensAuctions.json');
  fs.writeFileSync(feAbiPath, JSON.stringify(auctionsArtifact.abi, null, 2));
  console.log('✓ Mirrored ABI to', feAbiPath);

  console.log('\n=== NEXT STEPS ===');
  console.log(`npx hardhat verify --network bscTestnet ${newAddr} ${feeRecipient}`);
  console.log('cd ../frontend && pnpm build');
  console.log('Upload dist/ to Cloudflare + cache purge');
  console.log('\nOLD auctions address (now orphan):', oldAddr);
  console.log('NEW auctions address:               ', newAddr);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
