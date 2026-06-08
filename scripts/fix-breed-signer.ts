// PIXENS — Rotate PixensBreeding.trustedSigner to match Supabase edge fn key.
//
// Root cause of mainnet breed tx revert (round 36): mainnet contract was
// deployed with `trustedSigner_ = deployer.address` (0xA487...0762), but the
// `sign_function` Supabase edge fn signs with TRUSTED_SIGNER PK that recovers
// to 0xAE32d00189f6aED7a2A4709F4581eB817450Bf5C (per signEndpoint.ts:6 doc).
// → SignedActionLib.verify() returns false → "Bad signature" revert.
//
// Fix: setTrustedSigner(0xAE32...) on PixensBreeding. ~$0.05 gas.
//
// Run: pnpm hardhat run scripts/fix-breed-signer.ts --network bscMainnet

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

const SERVER_SIGNER = '0xAE32d00189f6aED7a2A4709F4581eB817450Bf5C';

async function main() {
  const [deployer] = await ethers.getSigners();
  const netName = network.name;
  const file = path.join(__dirname, '..', 'deployments', `${netName}.json`);
  if (!fs.existsSync(file)) {
    throw new Error(`No deployments file at ${file} for network "${netName}"`);
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const breedingAddr = data.contracts.PixensBreeding;
  if (!breedingAddr) throw new Error('No PixensBreeding address in deployments');

  const breeding = await ethers.getContractAt('PixensBreeding', breedingAddr);

  console.log('Network:           ', netName, '(chainId', (await ethers.provider.getNetwork()).chainId.toString() + ')');
  console.log('Caller:            ', deployer.address);
  console.log('PixensBreeding:    ', breedingAddr);
  console.log('───────────────────────────────────────────────────────────');

  const ownerOnChain = await breeding.owner();
  const trustedOnChain = await breeding.trustedSigner();
  console.log('Current owner:           ', ownerOnChain);
  console.log('Current trustedSigner:   ', trustedOnChain);
  console.log('Target trustedSigner:    ', SERVER_SIGNER);
  console.log('───────────────────────────────────────────────────────────');

  if (ownerOnChain.toLowerCase() !== deployer.address.toLowerCase()) {
    throw new Error(`Caller is not owner. Owner = ${ownerOnChain}, caller = ${deployer.address}`);
  }

  if (trustedOnChain.toLowerCase() === SERVER_SIGNER.toLowerCase()) {
    console.log('✓ trustedSigner already matches target — no rotation needed.');
    return;
  }

  console.log('Mismatch confirmed. Rotating signer...');
  const tx = await breeding.setTrustedSigner(SERVER_SIGNER);
  console.log('  tx hash:', tx.hash);
  const r = await tx.wait();
  console.log(`  ✓ mined block ${r!.blockNumber} (gas ${r!.gasUsed})`);

  const trustedAfter = await breeding.trustedSigner();
  console.log('───────────────────────────────────────────────────────────');
  console.log('New trustedSigner:       ', trustedAfter);
  if (trustedAfter.toLowerCase() !== SERVER_SIGNER.toLowerCase()) {
    throw new Error('Post-tx read shows trustedSigner still mismatched. Aborting.');
  }
  console.log('✓ Rotation complete. Breed tx should now pass signature verify.');
}

main().catch((e) => { console.error(e); process.exit(1); });
