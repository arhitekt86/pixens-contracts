// Round 26 (2026-05-09) testnet QA — sync PixensTournament tierConfig to
// match the frontend's TOURNAMENT_TIERS values (game/tournament.ts).
// Without this the contract requires 5x more BNB than UI displays so
// every entry reverts at the contract's "Insufficient entry fee" guard.
//
// MAINNET: replace these values with the production tier prices BEFORE
// running on bsc.
//
// Run from contracts/ workspace:
//   pnpm hardhat run scripts/setTournamentTiers.ts --network bscTestnet

import { ethers } from 'hardhat';
import addrs from '../deployments/bscTestnet.json';

const TIERS = [
  // [tier, entryFee, prizePool, requiresHighTier, active]
  { idx: 0, name: 'Bronze',  entry: '0.001',  prize: '0.0019', high: false, active: true },
  { idx: 1, name: 'Silver',  entry: '0.005',  prize: '0.0095', high: false, active: true },
  { idx: 2, name: 'Gold',    entry: '0.02',   prize: '0.037',  high: true,  active: true },
  { idx: 3, name: 'Diamond', entry: '0.05',   prize: '0.09',   high: true,  active: true },
];

async function main() {
  const [signer] = await ethers.getSigners();
  console.log('Owner:', signer.address);

  const tournamentAddr = (addrs as any).contracts.PixensTournament.address;
  console.log('Tournament:', tournamentAddr);

  const tournament = await ethers.getContractAt('PixensTournament', tournamentAddr);

  for (const t of TIERS) {
    const entryWei = ethers.parseEther(t.entry);
    const prizeWei = ethers.parseEther(t.prize);
    console.log(`\nSetting ${t.name} (idx ${t.idx})`);
    console.log(`  entry: ${t.entry} BNB / prize: ${t.prize} BNB / high-tier: ${t.high}`);
    const tx = await tournament.setTierConfig(t.idx, entryWei, prizeWei, t.high, t.active);
    await tx.wait();
    console.log(`  ✓ tx ${tx.hash.slice(0, 12)}…`);
  }

  console.log('\n=== DONE ===');
  console.log('Tournament tier config now matches frontend TOURNAMENT_TIERS.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
