// PIXENS — PixensPresale.sol mainnet deploy with R35 stage timing.
//
// Per Grega: 30/20/20 day stages starting NOW (immediate). Stage prices +
// caps + APY match testnet ($0.018/$0.024/$0.030, 60M/80M/60M, 100/75/50%).
// BNB referral 10% pattern stays as-is.
//
// SaleToken NOT set at deploy — owner sets real $PIXENS ERC-20 address
// post-TGE via setSaleToken() before enableClaims(). Until then, buyers
// accumulate tokensOwed[] but cannot claim (matches mainnet TGE coordination).

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ORACLE_BY_CHAIN: Record<number, string> = {
  56: '0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE', // BSC mainnet BNB/USD
  97: '0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526', // BSC testnet
};

async function main() {
  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);
  const chainId = Number(network.config.chainId);

  console.log('═══════════════════════════════════════════════════════════');
  console.log(`  PIXENS PRESALE MAINNET DEPLOY — chain ${chainId}`);
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Balance:  ${ethers.formatEther(balance)} BNB`);

  if (network.name !== 'bscMainnet') {
    throw new Error('REFUSING: mainnet-only. Use deploy-presale.ts for testnet.');
  }

  const file = path.join(__dirname, '..', 'deployments', 'bscMainnet.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const genesisAddr = data.contracts?.PixensGenesis;
  if (!genesisAddr) throw new Error('PixensGenesis missing from bscMainnet.json');

  const oracleAddr = ORACLE_BY_CHAIN[chainId];
  if (!oracleAddr) throw new Error(`No Chainlink BNB/USD oracle for chain ${chainId}`);

  console.log(`Genesis (NFT gate):  ${genesisAddr}`);
  console.log(`Chainlink oracle:    ${oracleAddr}`);

  // Stage timing — Grega R35 decision: 30/20/20 days = 70 day total presale.
  // Stage 1 starts immediately (block.timestamp on construction).
  const DAY = 86400n;
  const stage1Duration = 30n * DAY;
  const stage2Duration = 20n * DAY;
  const stage3Duration = 20n * DAY;

  const now = BigInt((await ethers.provider.getBlock('latest'))!.timestamp);
  const t0 = now;                              // stage 1 starts NOW
  const t1 = t0 + stage1Duration;              // stage 1 ends / stage 2 starts
  const t2 = t1 + stage2Duration;              // stage 2 ends / stage 3 starts
  const t3 = t2 + stage3Duration;              // stage 3 ends (presale ends)

  const stages = [
    {
      priceUsd_e18: ethers.parseUnits('0.018', 18),
      cap:          ethers.parseEther('60000000'),
      sold:         0n,
      startsAt:     t0,
      endsAt:       t1,
      apyBps:       10000,  // 100%
    },
    {
      priceUsd_e18: ethers.parseUnits('0.024', 18),
      cap:          ethers.parseEther('80000000'),
      sold:         0n,
      startsAt:     t1,
      endsAt:       t2,
      apyBps:       7500,   // 75%
    },
    {
      priceUsd_e18: ethers.parseUnits('0.030', 18),
      cap:          ethers.parseEther('60000000'),
      sold:         0n,
      startsAt:     t2,
      endsAt:       t3,
      apyBps:       5000,   // 50%
    },
  ];

  console.log('───────────────────────────────────────────────────────────');
  console.log(`Stage 1: 60M tokens @ $0.018 · 100% APY · 30 days`);
  console.log(`         ${new Date(Number(t0) * 1000).toISOString()}`);
  console.log(`         → ${new Date(Number(t1) * 1000).toISOString()}`);
  console.log(`Stage 2: 80M tokens @ $0.024 · 75% APY · 20 days`);
  console.log(`         → ${new Date(Number(t2) * 1000).toISOString()}`);
  console.log(`Stage 3: 60M tokens @ $0.030 · 50% APY · 20 days`);
  console.log(`         → ${new Date(Number(t3) * 1000).toISOString()}`);
  console.log(`Total presale window: 70 days`);
  console.log(`Total cap: 200M $PIXENS · target raise ~$4M`);
  console.log('───────────────────────────────────────────────────────────');

  console.log('Deploying PixensPresale...');
  const Presale = await ethers.getContractFactory('PixensPresale');
  const presale = await Presale.deploy(genesisAddr, oracleAddr, stages);
  await presale.waitForDeployment();
  const presaleAddr = await presale.getAddress();
  console.log(`  ✓ ${presaleAddr}`);

  // Live oracle sanity
  try {
    const livePrice = await presale.bnbUsdPrice_e8();
    console.log(`  Live BNB/USD oracle: $${(Number(livePrice) / 1e8).toFixed(2)}`);
  } catch (err) {
    console.warn(`  ⚠️ Oracle read failed: ${(err as Error).message}`);
  }
  console.log(`  saleToken: ${await presale.saleToken()} (zero — set pre-TGE)`);
  console.log(`  claimsEnabled: ${await presale.claimsEnabled()} (false — flip pre-TGE)`);
  console.log('───────────────────────────────────────────────────────────');

  // Persist
  data.contracts.PixensPresale = presaleAddr;
  data.notes = {
    ...(data.notes ?? {}),
    presaleDeployedAt: new Date().toISOString(),
    presaleDeployReason: 'Mainnet launch — 30/20/20 day stages, immediate Stage 1 start, no saleToken yet (real $PIXENS deploy + setSaleToken + enableClaims = post-presale TGE day).',
    presaleStageWindowsISO: {
      stage1: `${new Date(Number(t0) * 1000).toISOString()} → ${new Date(Number(t1) * 1000).toISOString()}`,
      stage2: `${new Date(Number(t1) * 1000).toISOString()} → ${new Date(Number(t2) * 1000).toISOString()}`,
      stage3: `${new Date(Number(t2) * 1000).toISOString()} → ${new Date(Number(t3) * 1000).toISOString()}`,
    },
  };
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  console.log(`Wrote ${file}`);

  // Mirror to frontend
  const feAddr = path.join(__dirname, '..', '..', 'frontend', 'src', 'contracts', 'addresses.json');
  let feJson: Record<string, unknown> = {};
  if (fs.existsSync(feAddr)) feJson = JSON.parse(fs.readFileSync(feAddr, 'utf8'));
  if (!feJson['56']) feJson['56'] = {};
  (feJson['56'] as Record<string, string>).PixensPresale = presaleAddr;
  fs.writeFileSync(feAddr, JSON.stringify(feJson, null, 2) + '\n');
  console.log(`Mirrored to ${feAddr}`);

  console.log('═══════════════════════════════════════════════════════════');
  console.log('MAINNET PRESALE LIVE.');
  console.log(`Presale: ${presaleAddr}`);
  console.log(`Stage 1 (30 days, 100% APY) LIVE NOW — visit pixens.io/presale`);
}

main().catch((e) => { console.error(e); process.exit(1); });
