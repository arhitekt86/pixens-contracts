// R41.5W round 5 (Grega 2026-05-24) — admin script to RESET the current
// presale stage countdown to a fixed number of days from `now`.
//
// Usage (from contracts/ dir):
//   STAGE_EXTEND_DAYS=31 pnpm hardhat run scripts/extend-presale-stage.ts --network bscMainnet
//
// Calls PixensPresale.setStageEndsAt(currentStageId, now + N*86400). The
// contract requires the new endsAt to be > the stage's startsAt (always
// true for any future timestamp).
//
// Idempotent: re-running with the same N just re-stamps the deadline to
// `now + N days` — no harm. Tx is gas-cheap (single SSTORE).

import { ethers } from 'hardhat';
import fs from 'fs';
import path from 'path';

async function main() {
  const network = (await ethers.provider.getNetwork()).name || 'unknown';
  const days = Number(process.env.STAGE_EXTEND_DAYS ?? 31);
  if (!Number.isFinite(days) || days < 1) {
    throw new Error(`STAGE_EXTEND_DAYS must be a positive number; got ${process.env.STAGE_EXTEND_DAYS}`);
  }

  // Resolve PixensPresale address from per-network deployments file.
  const deploymentsPath = path.resolve(__dirname, `../deployments/${network}.json`);
  if (!fs.existsSync(deploymentsPath)) {
    throw new Error(`No deployments file at ${deploymentsPath}. Deploy presale first.`);
  }
  const dep = JSON.parse(fs.readFileSync(deploymentsPath, 'utf8'));
  // Deployment shape: { contracts: { PixensPresale: "0x..." } } (real
  // mainnet file) OR top-level { PixensPresale } (legacy). Try both.
  const presaleAddr: string | undefined =
    dep?.contracts?.PixensPresale ?? dep?.PixensPresale ?? dep?.presale ?? dep?.Presale;
  if (!presaleAddr) {
    throw new Error(`PixensPresale address not found in ${deploymentsPath}. Keys: ${Object.keys(dep).join(', ')}`);
  }

  const [signer] = await ethers.getSigners();
  console.log(`▸ Network:           ${network}`);
  console.log(`▸ Signer (owner):    ${await signer.getAddress()}`);
  console.log(`▸ PixensPresale:     ${presaleAddr}`);
  console.log(`▸ New duration:      ${days} days from now`);

  const presale = await ethers.getContractAt('PixensPresale', presaleAddr, signer);
  const currentStageId: number = await presale.currentStageId();
  const stage = await presale.stages(currentStageId);
  const startsAt = Number(stage.startsAt);
  const oldEndsAt = Number(stage.endsAt);
  const nowSec = Math.floor(Date.now() / 1000);
  const newEndsAt = nowSec + days * 86_400;

  console.log(`▸ Current stageId:   ${currentStageId}`);
  console.log(`▸ Stage startsAt:    ${new Date(startsAt * 1000).toISOString()}`);
  console.log(`▸ Stage endsAt OLD:  ${new Date(oldEndsAt * 1000).toISOString()}`);
  console.log(`▸ Stage endsAt NEW:  ${new Date(newEndsAt * 1000).toISOString()}`);

  if (newEndsAt <= startsAt) {
    throw new Error(`Computed newEndsAt (${newEndsAt}) <= stage startsAt (${startsAt}). Contract would revert.`);
  }

  const tx = await presale.setStageEndsAt(currentStageId, newEndsAt);
  console.log(`▸ Tx hash:           ${tx.hash}`);
  const rec = await tx.wait();
  console.log(`✓ Confirmed in block ${rec?.blockNumber}. Stage ${currentStageId} now ends in ${days} days.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
