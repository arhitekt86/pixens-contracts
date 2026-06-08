// PIXENS — full deploy script (BSC testnet / mainnet).
//
// Deploys ALL 9 contracts in dependency order + wires roles + writes
// addresses to deployments/<network>.json for frontend integration.
//
// Order:
//   1. PixensGenesis      (no deps)
//   2. PixensPets         (no deps)
//   3. PixensEggs         (no deps)
//   4. PixensBreeding     (depends on Genesis + Eggs + trusted signer)
//   5. PixensTournament   (depends on trusted signer)
//   6. PixensMarketplace  (depends on fee recipient)
//   7. PixensAuctions     (depends on fee recipient)
//   8. PixensVRF          (depends on trusted signer)
//
// Post-deploy wiring:
//   - PixensEggs.MINTER_ROLE → PixensBreeding (so breeding can mint eggs)
//   - PixensEggs.HATCHER_ROLE → PixensBreeding (so hatch can burn eggs)
//   - PixensMarketplace.allowedCollection → all 3 NFT contracts
//   - PixensAuctions.allowedCollection → all 3 NFT contracts
//   - PixensVRF.allowedConsumer → PixensBreeding (when wired to use VRF)
//
// Usage:
//   pnpm deploy:testnet
//   pnpm deploy:mainnet  (CAREFUL — uses real BNB)
//
// Requires .env with PRIVATE_KEY + BSCSCAN_API_KEY + (optional) overrides.
import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function main() {
  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);

  console.log('═══════════════════════════════════════════════════════════');
  console.log(`  PIXENS — full deploy → ${network.name}`);
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`Deployer:  ${deployer.address}`);
  console.log(`Balance:   ${ethers.formatEther(balance)} BNB`);
  console.log(`Chain ID:  ${network.config.chainId}`);
  console.log('───────────────────────────────────────────────────────────');

  if (balance < ethers.parseEther('0.5')) {
    console.warn('⚠️  Low balance — full deploy needs ~0.3 BNB for gas. Get more from');
    console.warn('   https://testnet.bnbchain.org/faucet-smart');
  }

  // === Per-env config ===
  // Two-wallet split (production):
  //   CREATOR_MULTISIG  → mint revenue + EIP-2981 royalty + contract owner
  //   OPS_MULTISIG      → marketplace fee + auction fee + tournament rake
  //   TRUSTED_SIGNER    → server-signed actions (hatch reveal, tournament prize)
  // Testnet: all default to deployer (single wallet OK with zero stakes).
  // Mainnet: each MUST be a distinct multi-sig (Gnosis Safe).
  const pixenBaseURI = process.env.PIXEN_BASE_URI ?? 'https://pixens.io/api/nft/pixen/';
  const petBaseURI   = process.env.PET_BASE_URI ?? 'https://pixens.io/api/nft/pet/';
  const eggBaseURI   = process.env.EGG_BASE_URI ?? 'https://pixens.io/api/nft/egg/';
  const creatorMultisig = process.env.CREATOR_MULTISIG ?? process.env.ROYALTY_RECIPIENT ?? deployer.address;
  const opsMultisig     = process.env.OPS_MULTISIG     ?? process.env.FEE_RECIPIENT     ?? deployer.address;
  const trustedSigner   = process.env.TRUSTED_SIGNER ?? deployer.address;
  // Backwards-compat aliases for existing scripts that still read these names.
  const royaltyRecipient = creatorMultisig;
  const feeRecipient = opsMultisig;
  const royaltyBps = 250; // 2.5%

  console.log(`Pixen baseURI:    ${pixenBaseURI}`);
  console.log(`Pet baseURI:      ${petBaseURI}`);
  console.log(`Egg baseURI:      ${eggBaseURI}`);
  console.log(`CREATOR multisig: ${creatorMultisig}  (mint revenue + ${royaltyBps / 100}% royalty)`);
  console.log(`OPS multisig:     ${opsMultisig}  (platform fees + auction fees)`);
  console.log(`Trusted signer:   ${trustedSigner}  (server-signed actions only)`);
  if (creatorMultisig === deployer.address || opsMultisig === deployer.address) {
    if (network.name === 'bscMainnet') {
      throw new Error('MAINNET DEPLOY BLOCKED: CREATOR_MULTISIG + OPS_MULTISIG must be distinct multi-sigs (not deployer). Set both env vars to Gnosis Safe addresses.');
    }
    console.warn('⚠️  Testnet: using deployer as CREATOR/OPS recipient (OK for testnet).');
  }
  console.log('───────────────────────────────────────────────────────────');

  // === 1-3. Deploy NFT collections ===
  console.log('1/8 Deploying PixensGenesis...');
  const Genesis = await ethers.getContractFactory('PixensGenesis');
  const pixens = await Genesis.deploy(pixenBaseURI, royaltyRecipient, royaltyBps);
  await pixens.waitForDeployment();
  const pixensAddr = await pixens.getAddress();
  console.log(`   ✓ ${pixensAddr}`);

  console.log('2/8 Deploying PixensPets...');
  const Pets = await ethers.getContractFactory('PixensPets');
  const pets = await Pets.deploy(petBaseURI, royaltyRecipient, royaltyBps);
  await pets.waitForDeployment();
  const petsAddr = await pets.getAddress();
  console.log(`   ✓ ${petsAddr}`);

  console.log('3/8 Deploying PixensEggs...');
  const Eggs = await ethers.getContractFactory('PixensEggs');
  const eggs = await Eggs.deploy(eggBaseURI, royaltyRecipient, royaltyBps);
  await eggs.waitForDeployment();
  const eggsAddr = await eggs.getAddress();
  console.log(`   ✓ ${eggsAddr}`);

  // === 4. Breeding (depends on Genesis + Eggs) ===
  console.log('4/8 Deploying PixensBreeding...');
  const Breeding = await ethers.getContractFactory('PixensBreeding');
  const breeding = await Breeding.deploy(pixensAddr, eggsAddr, trustedSigner);
  await breeding.waitForDeployment();
  const breedingAddr = await breeding.getAddress();
  console.log(`   ✓ ${breedingAddr}`);

  // === 5. Tournament ===
  console.log('5/8 Deploying PixensTournament...');
  const Tournament = await ethers.getContractFactory('PixensTournament');
  const tournament = await Tournament.deploy(trustedSigner);
  await tournament.waitForDeployment();
  const tournamentAddr = await tournament.getAddress();
  console.log(`   ✓ ${tournamentAddr}`);

  // === 6. Marketplace ===
  console.log('6/8 Deploying PixensMarketplace...');
  const Marketplace = await ethers.getContractFactory('PixensMarketplace');
  const marketplace = await Marketplace.deploy(feeRecipient);
  await marketplace.waitForDeployment();
  const marketplaceAddr = await marketplace.getAddress();
  console.log(`   ✓ ${marketplaceAddr}`);

  // === 7. Auctions ===
  console.log('7/8 Deploying PixensAuctions...');
  const Auctions = await ethers.getContractFactory('PixensAuctions');
  const auctions = await Auctions.deploy(feeRecipient);
  await auctions.waitForDeployment();
  const auctionsAddr = await auctions.getAddress();
  console.log(`   ✓ ${auctionsAddr}`);

  // === 8. VRF ===
  console.log('8/8 Deploying PixensVRF...');
  const VRF = await ethers.getContractFactory('PixensVRF');
  const vrf = await VRF.deploy(trustedSigner);
  await vrf.waitForDeployment();
  const vrfAddr = await vrf.getAddress();
  console.log(`   ✓ ${vrfAddr}`);

  console.log('───────────────────────────────────────────────────────────');
  console.log('Wiring roles + permissions...');

  // === Wire PixensEggs roles ===
  // Breeding contract gets MINTER_ROLE (mint eggs on breed) + HATCHER_ROLE (burn eggs on hatch)
  console.log('  → Granting MINTER_ROLE on Eggs to Breeding...');
  await (await eggs.grantRole(await eggs.MINTER_ROLE(), breedingAddr)).wait();
  console.log('  → Granting HATCHER_ROLE on Eggs to Breeding...');
  await (await eggs.grantRole(await eggs.HATCHER_ROLE(), breedingAddr)).wait();

  // === Wire Genesis hatcher (Round 25 — separation of concerns) ===
  // PixensBreeding is the ONLY address authorized to call hatchMint on
  // PixensGenesis. This way the trusted signer key (in Supabase) only
  // signs reveal digests; it does NOT have owner authority on Genesis.
  console.log('  → Setting Genesis hatcher = PixensBreeding...');
  await (await pixens.setHatcher(breedingAddr)).wait();

  // === Allow NFT collections in Marketplace + Auctions ===
  console.log('  → Allowing collections in Marketplace...');
  await (await marketplace.setCollectionAllowed(pixensAddr, true)).wait();
  await (await marketplace.setCollectionAllowed(petsAddr, true)).wait();
  await (await marketplace.setCollectionAllowed(eggsAddr, true)).wait();

  console.log('  → Allowing collections in Auctions...');
  await (await auctions.setCollectionAllowed(pixensAddr, true)).wait();
  await (await auctions.setCollectionAllowed(petsAddr, true)).wait();
  await (await auctions.setCollectionAllowed(eggsAddr, true)).wait();

  // === Allow Breeding as VRF consumer (for future VRF-mode breeding rolls) ===
  console.log('  → Allowing Breeding as VRF consumer...');
  await (await vrf.setConsumerAllowed(breedingAddr, true)).wait();

  // === Two-step ownership transfer to CREATOR multi-sig (mainnet only) ===
  // Ownable2Step: deployer proposes, multi-sig accepts via separate tx.
  // We propose here from the deployer; the multi-sig signers must then
  // submit `acceptOwnership()` on each contract before the transfer
  // takes effect. Until accept, deployer remains owner — fail-safe if
  // multi-sig is misconfigured.
  if (creatorMultisig !== deployer.address) {
    console.log('───────────────────────────────────────────────────────────');
    console.log(`Proposing ownership transfer to CREATOR multisig: ${creatorMultisig}`);
    console.log(`  (multi-sig MUST call acceptOwnership() on each contract to finalize)`);
    await (await pixens.transferOwnership(creatorMultisig)).wait();
    console.log(`  ✓ PixensGenesis pendingOwner = ${creatorMultisig}`);
    await (await pets.transferOwnership(creatorMultisig)).wait();
    console.log(`  ✓ PixensPets pendingOwner = ${creatorMultisig}`);
    await (await breeding.transferOwnership(creatorMultisig)).wait();
    console.log(`  ✓ PixensBreeding pendingOwner = ${creatorMultisig}`);
    await (await tournament.transferOwnership(creatorMultisig)).wait();
    console.log(`  ✓ PixensTournament pendingOwner = ${creatorMultisig}`);
    await (await marketplace.transferOwnership(creatorMultisig)).wait();
    console.log(`  ✓ PixensMarketplace pendingOwner = ${creatorMultisig}`);
    await (await auctions.transferOwnership(creatorMultisig)).wait();
    console.log(`  ✓ PixensAuctions pendingOwner = ${creatorMultisig}`);
    await (await vrf.transferOwnership(creatorMultisig)).wait();
    console.log(`  ✓ PixensVRF pendingOwner = ${creatorMultisig}`);
    // Eggs uses AccessControl (no Ownable). DEFAULT_ADMIN_ROLE transfer
    // is two-step too: grant + (deployer) renounce. Skipped here — the
    // multi-sig should run a follow-up script that:
    //   1. eggs.grantRole(DEFAULT_ADMIN_ROLE, multisig)
    //   2. eggs.renounceRole(DEFAULT_ADMIN_ROLE, deployer)
    // (in that order, atomic via Safe transaction batch).
    console.log(`  ⚠ PixensEggs uses AccessControl — admin role transfer must run separately:`);
    console.log(`      eggs.grantRole(DEFAULT_ADMIN_ROLE, ${creatorMultisig})`);
    console.log(`      eggs.renounceRole(DEFAULT_ADMIN_ROLE, deployer)`);
  }

  console.log('───────────────────────────────────────────────────────────');

  // === Persist deployment record ===
  const deploymentsDir = path.join(__dirname, '..', 'deployments');
  fs.mkdirSync(deploymentsDir, { recursive: true });

  const out = {
    network: network.name,
    chainId: network.config.chainId,
    deployer: deployer.address,
    timestamp: new Date().toISOString(),
    config: {
      pixenBaseURI, petBaseURI, eggBaseURI,
      royaltyRecipient, feeRecipient, trustedSigner,
      royaltyBps,
    },
    contracts: {
      PixensGenesis:      { address: pixensAddr,      args: [pixenBaseURI, royaltyRecipient, royaltyBps] },
      PixensPets:         { address: petsAddr,        args: [petBaseURI, royaltyRecipient, royaltyBps] },
      PixensEggs:         { address: eggsAddr,        args: [eggBaseURI, royaltyRecipient, royaltyBps] },
      PixensBreeding:     { address: breedingAddr,    args: [pixensAddr, eggsAddr, trustedSigner] },
      PixensTournament:   { address: tournamentAddr,  args: [trustedSigner] },
      PixensMarketplace:  { address: marketplaceAddr, args: [feeRecipient] },
      PixensAuctions:     { address: auctionsAddr,    args: [feeRecipient] },
      PixensVRF:          { address: vrfAddr,         args: [trustedSigner] },
    },
  };
  const outPath = path.join(deploymentsDir, `${network.name}.json`);
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(`Saved deployment record → ${path.relative(process.cwd(), outPath)}`);

  console.log('───────────────────────────────────────────────────────────');
  console.log('VERIFY ON BSCSCAN (run each command):');
  console.log('');
  console.log(`  npx hardhat verify --network ${network.name} ${pixensAddr} "${pixenBaseURI}" ${royaltyRecipient} ${royaltyBps}`);
  console.log(`  npx hardhat verify --network ${network.name} ${petsAddr} "${petBaseURI}" ${royaltyRecipient} ${royaltyBps}`);
  console.log(`  npx hardhat verify --network ${network.name} ${eggsAddr} "${eggBaseURI}" ${royaltyRecipient} ${royaltyBps}`);
  console.log(`  npx hardhat verify --network ${network.name} ${breedingAddr} ${pixensAddr} ${eggsAddr} ${trustedSigner}`);
  console.log(`  npx hardhat verify --network ${network.name} ${tournamentAddr} ${trustedSigner}`);
  console.log(`  npx hardhat verify --network ${network.name} ${marketplaceAddr} ${feeRecipient}`);
  console.log(`  npx hardhat verify --network ${network.name} ${auctionsAddr} ${feeRecipient}`);
  console.log(`  npx hardhat verify --network ${network.name} ${vrfAddr} ${trustedSigner}`);
  console.log('───────────────────────────────────────────────────────────');
  console.log('NEXT:');
  console.log(`  1. Run the verify commands above (one-time per address)`);
  console.log(`  2. Copy deployments/${network.name}.json → frontend/src/contracts/addresses.json`);
  console.log(`  3. Wire frontend wagmi hooks (mint, list, bid, breed, claim) using the ABIs in artifacts/`);
  console.log(`  4. Set up server-signing service for breeding/tournament/VRF (see SignedActionLib.sol)`);
  console.log('═══════════════════════════════════════════════════════════');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
