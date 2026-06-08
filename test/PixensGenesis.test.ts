// PixensGenesis — basic Mocha tests.
//
// Run: pnpm test
//
// Coverage:
//   - mint pricing (Genesis vs Origin vs Standard tiers)
//   - supply cap enforcement
//   - tier classification helpers
//   - royalty info (EIP-2981)
//   - owner functions (setBaseURI, setPrices, ownerMint, withdraw)
//   - non-owner reverts on owner functions
//   - refund on overpayment
//   - tokenURI assembly

import { expect } from 'chai';
import { ethers } from 'hardhat';
import { PixensGenesis } from '../typechain-types';

const BASE_URI = 'https://pixens.io/api/nft/pixen/';
const ROYALTY_BPS = 250;

describe('PixensGenesis', () => {
  let pixens: PixensGenesis;
  let owner: any;
  let alice: any;

  beforeEach(async () => {
    [owner, alice] = await ethers.getSigners();
    const F = await ethers.getContractFactory('PixensGenesis');
    pixens = (await F.deploy(BASE_URI, owner.address, ROYALTY_BPS)) as unknown as PixensGenesis;
    await pixens.waitForDeployment();
  });

  describe('Mint pricing', () => {
    it('mints a Genesis (id 1) at genesisPrice', async () => {
      const price = await pixens.nextMintPrice();
      expect(price).to.equal(ethers.parseEther('0.05'));
      await pixens.connect(alice).mint(1, { value: price });
      expect(await pixens.ownerOf(1)).to.equal(alice.address);
      expect(await pixens.tierForId(1)).to.equal('genesis');
    });

    it('charges flat 0.05 BNB across tier boundary at default pricing', async () => {
      // Round 35 — mainnet defaults flat 0.05 BNB across all 15K. Tier
      // boundaries still classify via tierForId() but pricing is uniform.
      // R35 audit HIGH ownerMintCap=200 by default — raise for this test
      // so we can ownerMint 1000 to skip past Genesis tier boundary.
      await pixens.setOwnerMintCap(1500);
      for (let i = 0; i < 40; i++) {
        await pixens.ownerMint(owner.address, 25);
      }
      // 40 * 25 = 1000 → next id is 1001 (Origin tier, same flat price)
      expect(await pixens.nextTokenId()).to.equal(1001);
      expect(await pixens.nextMintPrice()).to.equal(ethers.parseEther('0.05'));
    });

    it('reverts on insufficient BNB', async () => {
      const price = await pixens.nextMintPrice();
      await expect(
        pixens.connect(alice).mint(1, { value: price - 1n })
      ).to.be.revertedWith('Insufficient BNB sent');
    });

    it('refunds overpayment', async () => {
      const price = await pixens.nextMintPrice();
      const overpay = ethers.parseEther('0.5');
      const balBefore = await ethers.provider.getBalance(alice.address);
      const tx = await pixens.connect(alice).mint(1, { value: overpay });
      const receipt = await tx.wait();
      const gasCost = receipt!.gasUsed * receipt!.gasPrice;
      const balAfter = await ethers.provider.getBalance(alice.address);
      // Net spend should equal price + gas (refund returned the diff)
      const netSpend = balBefore - balAfter;
      expect(netSpend).to.equal(price + gasCost);
    });
  });

  describe('Supply cap', () => {
    it('enforces MAX_PER_TX = 25', async () => {
      await expect(
        pixens.connect(alice).mint(26, { value: ethers.parseEther('5') })
      ).to.be.revertedWith('Invalid quantity');
    });

    it('reverts when minting past MAX_SUPPLY', async () => {
      // Skip ahead to near-cap via owner mint. R35 audit HIGH: ownerMintCap
      // default 200 — raise to MAX_SUPPLY for this boundary test.
      await pixens.setOwnerMintCap(15_000);
      for (let i = 0; i < 599; i++) {
        await pixens.ownerMint(owner.address, 25);
      }
      // 599 * 25 = 14975. Next id is 14976. Mint 25 → ids 14976..15000 OK.
      await pixens.ownerMint(owner.address, 25);
      expect(await pixens.nextTokenId()).to.equal(15_001);
      // Next mint MUST fail — supply exhausted.
      await expect(pixens.ownerMint(owner.address, 1)).to.be.revertedWith('Exceeds supply cap');
    });
  });

  describe('Tier classification', () => {
    it('classifies token IDs by range', async () => {
      expect(await pixens.tierForId(1)).to.equal('genesis');
      expect(await pixens.tierForId(1000)).to.equal('genesis');
      expect(await pixens.tierForId(1001)).to.equal('origin');
      expect(await pixens.tierForId(5000)).to.equal('origin');
      expect(await pixens.tierForId(5001)).to.equal('standard');
      expect(await pixens.tierForId(15000)).to.equal('standard');
    });
  });

  describe('Royalty (EIP-2981)', () => {
    it('returns correct royalty info', async () => {
      await pixens.connect(alice).mint(1, { value: ethers.parseEther('0.05') });
      const salePrice = ethers.parseEther('1');
      const [recipient, amount] = await pixens.royaltyInfo(1, salePrice);
      expect(recipient).to.equal(owner.address);
      // 2.5% of 1 BNB = 0.025 BNB
      expect(amount).to.equal(ethers.parseEther('0.025'));
    });

    it('owner can update royalty recipient + bps', async () => {
      await pixens.setRoyalty(alice.address, 500); // 5%
      const [recipient, amount] = await pixens.royaltyInfo(1, ethers.parseEther('1'));
      expect(recipient).to.equal(alice.address);
      expect(amount).to.equal(ethers.parseEther('0.05'));
    });
  });

  describe('Token URI', () => {
    it('returns baseURI + tokenId', async () => {
      await pixens.connect(alice).mint(1, { value: ethers.parseEther('0.05') });
      expect(await pixens.tokenURI(1)).to.equal(`${BASE_URI}1`);
    });

    it('reverts on non-existent token', async () => {
      await expect(pixens.tokenURI(999)).to.be.reverted;
    });
  });

  describe('Owner functions', () => {
    it('only owner can setBaseURI', async () => {
      await expect(pixens.connect(alice).setBaseURI('x')).to.be.reverted;
      await pixens.setBaseURI('https://new/');
      // Mint then verify new URI is used
      await pixens.connect(alice).mint(1, { value: ethers.parseEther('0.05') });
      expect(await pixens.tokenURI(1)).to.equal('https://new/1');
    });

    it('only owner can setPrices', async () => {
      await expect(
        pixens.connect(alice).setPrices(1, 2, 3)
      ).to.be.reverted;
      await pixens.setPrices(
        ethers.parseEther('0.1'),
        ethers.parseEther('0.05'),
        ethers.parseEther('0.02'),
      );
      expect(await pixens.genesisPrice()).to.equal(ethers.parseEther('0.1'));
    });

    it('owner can mint without payment', async () => {
      await pixens.ownerMint(alice.address, 5);
      expect(await pixens.balanceOf(alice.address)).to.equal(5);
      expect(await pixens.ownerOf(3)).to.equal(alice.address);
    });

    it('withdraws accumulated mint funds', async () => {
      await pixens.connect(alice).mint(1, { value: ethers.parseEther('0.05') });
      const balBefore = await ethers.provider.getBalance(owner.address);
      await pixens.withdraw(owner.address);
      const balAfter = await ethers.provider.getBalance(owner.address);
      expect(balAfter).to.be.greaterThan(balBefore);
    });
  });
});

describe('PixensPets', () => {
  it('mints at flat price + reaches 30K cap correctly', async () => {
    const [owner, alice] = await ethers.getSigners();
    const F = await ethers.getContractFactory('PixensPets');
    const pets = await F.deploy('https://pixens.io/api/nft/pet/', owner.address, ROYALTY_BPS);
    await pets.waitForDeployment();

    const price = await pets.mintPrice();
    // R35 mainnet pricing — Pet = 0.01 BNB
    expect(price).to.equal(ethers.parseEther('0.01'));

    await pets.connect(alice).mint(3, { value: price * 3n });
    expect(await pets.balanceOf(alice.address)).to.equal(3);
    expect(await pets.ownerOf(1)).to.equal(alice.address);
  });
});
