// PIXENS — enable claims on the R35 PixensPresale.
//
// Flow:
//   1. Read totalSold + totalStakingRewards from presale → know how much
//      MockERC20 we must transfer in to cover all claims.
//   2. Mint that amount + 10% buffer to deployer via MockERC20.mint().
//   3. Transfer the lot into the presale contract.
//   4. setSaleToken(mockERC20) + enableClaims() (owner-only).
//
// After this, every buyer can call claim() to receive their tokensOwed
// + stakingRewards in one tx.

import { ethers } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

const MOCK_ERC20 = '0x47bc5BB035B6690075e7149Ec181e084F2cF9Af1';

async function main() {
  const [deployer] = await ethers.getSigners();
  const file = path.join(__dirname, '..', 'deployments', 'bscTestnet.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const presaleAddr = data.contracts.PixensPresale;

  const presale = await ethers.getContractAt('PixensPresale', presaleAddr);
  const erc20 = await ethers.getContractAt('@openzeppelin/contracts/token/ERC20/IERC20.sol:IERC20', MOCK_ERC20);

  const totalSold = await presale.totalSold();
  const totalStakingRewards = await presale.totalStakingRewards();
  const need = totalSold + totalStakingRewards;
  // 10% buffer for any future accrual or rounding
  const buffer = need / 10n;
  const totalToTransfer = need + buffer;

  console.log('Presale         :', presaleAddr);
  console.log('MockERC20       :', MOCK_ERC20);
  console.log('totalSold       :', ethers.formatEther(totalSold), 'tokens');
  console.log('stakingRewards  :', ethers.formatEther(totalStakingRewards), 'tokens');
  console.log('Need + 10%      :', ethers.formatEther(totalToTransfer), 'tokens');

  const presaleBal = await erc20.balanceOf(presaleAddr);
  console.log('Presale balance :', ethers.formatEther(presaleBal), 'tokens');

  if (presaleBal < totalToTransfer) {
    const shortfall = totalToTransfer - presaleBal;
    console.log('───────────────────────────────────────────────────────────');
    console.log('Minting + transferring shortfall:', ethers.formatEther(shortfall), 'tokens');
    // MockERC20 has anyone-mint on testnet. Try mint(to, amount) signature.
    const mock = await ethers.getContractAt(
      ['function mint(address to, uint256 amount) external'],
      MOCK_ERC20,
    );
    const mintTx = await mock.mint(deployer.address, shortfall);
    await mintTx.wait();
    console.log('  ✓ minted', ethers.formatEther(shortfall), 'to deployer');

    const transferTx = await erc20.transfer(presaleAddr, shortfall);
    await transferTx.wait();
    console.log('  ✓ transferred to presale');
  } else {
    console.log('  Presale already has enough — skipping transfer.');
  }

  // Verify saleToken not yet set
  const curSaleToken = await presale.saleToken();
  if (curSaleToken === MOCK_ERC20) {
    console.log('saleToken already set to MockERC20 — skipping setSaleToken.');
  } else if (curSaleToken !== ethers.ZeroAddress) {
    console.log('⚠️  saleToken already set to a different token:', curSaleToken);
    console.log('    Aborting — remove this guard if intentional.');
    return;
  } else {
    console.log('───────────────────────────────────────────────────────────');
    const setTx = await presale.setSaleToken(MOCK_ERC20);
    await setTx.wait();
    console.log('  ✓ setSaleToken(', MOCK_ERC20, ')');
  }

  const claimsAlready = await presale.claimsEnabled();
  if (claimsAlready) {
    console.log('claimsEnabled already true.');
  } else {
    const ec = await presale.enableClaims();
    await ec.wait();
    console.log('  ✓ enableClaims()');
  }

  console.log('═══════════════════════════════════════════════════════════');
  console.log('Claims OPEN. Buyers can now call claim() to receive tokensOwed + stakingRewards.');
}

main().catch((e) => { console.error(e); process.exit(1); });
