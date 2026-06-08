// Continuation of deploy.ts after partial out-of-gas at step 8/8.
// Deploys remaining VRF + wires all roles + persists addresses.json.

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function main() {
  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Balance:  ${ethers.formatEther(balance)} BNB`);

  // Addresses from the previous partial deploy (step 1-7 succeeded)
  const pixensAddr      = '0x4AEC678b68A855b523664329C8ec995ADBc78B32';
  const petsAddr        = '0x7c1C131Fc02b87db8F115B642e33465e444a2b7b';
  const eggsAddr        = '0x05B9f24C54c3F9F66c962c65bBCDb695624b5603';
  const breedingAddr    = '0x26F3e317C529178e161b05c9b4773d46DC7dbE37';
  const tournamentAddr  = '0x278cCcDeE8F22BD441a6b94DF1C3EDC61E2061A0';
  const marketplaceAddr = '0x92eeD9De4FE4B42d074220aAB08e518053824753';
  const auctionsAddr    = '0x21aa38fB4dEe92b68B55feA6B62445556992dfd9';
  const trustedSigner   = process.env.TRUSTED_SIGNER ?? deployer.address;

  // === 8/8. VRF (was the failed step) ===
  console.log('8/8 Deploying PixensVRF...');
  const VRF = await ethers.getContractFactory('PixensVRF');
  const vrf = await VRF.deploy(trustedSigner);
  await vrf.waitForDeployment();
  const vrfAddr = await vrf.getAddress();
  console.log(`   ✓ ${vrfAddr}`);

  // Get contract instances for the rest of the wiring
  const pixens = await ethers.getContractAt('PixensGenesis', pixensAddr);
  const eggs = await ethers.getContractAt('PixensEggs', eggsAddr);
  const marketplace = await ethers.getContractAt('PixensMarketplace', marketplaceAddr);
  const auctions = await ethers.getContractAt('PixensAuctions', auctionsAddr);

  console.log('───────────────────────────────────────────────────────────');
  console.log('Wiring roles + permissions...');

  console.log('  → Granting MINTER_ROLE on Eggs to Breeding...');
  await (await eggs.grantRole(await eggs.MINTER_ROLE(), breedingAddr)).wait();
  console.log('  → Granting HATCHER_ROLE on Eggs to Breeding...');
  await (await eggs.grantRole(await eggs.HATCHER_ROLE(), breedingAddr)).wait();

  console.log('  → Setting Genesis hatcher = PixensBreeding...');
  await (await pixens.setHatcher(breedingAddr)).wait();

  console.log('  → Allowing collections in Marketplace...');
  await (await marketplace.setCollectionAllowed(pixensAddr, true)).wait();
  await (await marketplace.setCollectionAllowed(petsAddr, true)).wait();
  await (await marketplace.setCollectionAllowed(eggsAddr, true)).wait();

  console.log('  → Allowing collections in Auctions...');
  await (await auctions.setCollectionAllowed(pixensAddr, true)).wait();
  await (await auctions.setCollectionAllowed(petsAddr, true)).wait();
  await (await auctions.setCollectionAllowed(eggsAddr, true)).wait();

  console.log('  → Allowing Breeding as VRF consumer...');
  await (await vrf.setConsumerAllowed(breedingAddr, true)).wait();

  console.log('───────────────────────────────────────────────────────────');

  const deployments = {
    network: network.name,
    chainId: network.config.chainId,
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    contracts: {
      PixensGenesis:     pixensAddr,
      PixensPets:        petsAddr,
      PixensEggs:        eggsAddr,
      PixensBreeding:    breedingAddr,
      PixensTournament:  tournamentAddr,
      PixensMarketplace: marketplaceAddr,
      PixensAuctions:    auctionsAddr,
      PixensVRF:         vrfAddr,
    },
  };

  const outDir = path.join(__dirname, '..', 'deployments');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `${network.name}.json`);
  fs.writeFileSync(outPath, JSON.stringify(deployments, null, 2));
  console.log(`Wrote ${outPath}`);

  // Mirror to frontend
  const feAddr = path.join(__dirname, '..', '..', 'frontend', 'src', 'contracts', 'addresses.json');
  let feJson: any = {};
  if (fs.existsSync(feAddr)) {
    feJson = JSON.parse(fs.readFileSync(feAddr, 'utf8'));
  }
  feJson[network.config.chainId!.toString()] = deployments.contracts;
  fs.mkdirSync(path.dirname(feAddr), { recursive: true });
  fs.writeFileSync(feAddr, JSON.stringify(feJson, null, 2));
  console.log(`Wrote ${feAddr}`);

  console.log('───────────────────────────────────────────────────────────');
  console.log('Deploy complete. Addresses:');
  console.log(JSON.stringify(deployments.contracts, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
