# Reel script: Multichain Carry Vault, since inception

- **Format:** vertical 9:16 (1080×1920), about 75 s, English voice-over.
- **Voice:** calm, confident, not hype. Numbers in the voice-over are written the way they should be spoken; on-screen text uses digits.
- **Structure:** 9 scenes. Each one has the voice-over, on-screen text, visual and duration. The same scenes are in `scenes.json` beside this file.

---

## Scene 1: Hook (0:00–0:05, 5 s)

**Voice-over:**
> Bitcoin fell almost thirty percent in two days. Our vault came out with more Bitcoin.

**On-screen text:** `BTC −28.9% in 45 hours` → `Vault +6.0% in BTC`

**Visual:** `assets/chart-share-vs-wbtc.png`. Start zoomed in on the red crash, then pull out to the green line above 100.

---

## Scene 2: What it is (0:05–0:14, 9 s)

**Voice-over:**
> This is the Reental multichain carry vault. You deposit Bitcoin. The vault borrows dollars against it on Aave, on Ethereum, and lends them on RNT Lend, on Polygon, at a higher rate.

**On-screen text:** `Deposit WBTC` → `Borrow USDT on Aave · Ethereum` → `Lend on RNT Lend · Polygon`

**Visual:** `assets/MainTop.png` (live vault page mockup). Slow scroll down to the "Where the money is" panel.

---

## Scene 3: Steady carry (0:14–0:21, 7 s)

**Voice-over:**
> From launch on November seventeenth, it earned quietly. Plus zero point three five percent by December fourth. About seven percent a year, paid in Bitcoin.

**On-screen text:** `Live since 17 Nov 2026` · `+0.35% by 4 Dec` · `≈7% a year, in BTC`

**Visual:** `assets/chart-share-vs-wbtc.png`. Crop to the flat green line from 17 Nov to 3 Dec.

---

## Scene 4: The crash (0:21–0:30, 9 s)

**Voice-over:**
> Then Bitcoin dropped twenty-eight point nine percent in forty-five hours. Our loan-to-value climbed to seventy-six percent. Liquidation starts at eighty-five.

**On-screen text:** `BTC −28.9% in 45 h` · `LTV peak 76.29%` · `Liquidation at 85%`

**Visual:** `assets/chart-ltv.png`. Push in on the "Peak 76.29%" marker.

---

## Scene 5: No liquidity (0:30–0:37, 7 s)

**Voice-over:**
> The normal fix brings dollars back from Polygon. But RNT Lend had zero dollars free to withdraw.

**On-screen text:** `RNT Lend: 0 USDT0 free of 7.42M`

**Visual:** `assets/Main.png`. Crop to the Polygon card with the red "0 free" warning banner.

---

## Scene 6: The emergency path (0:37–0:48, 11 s)

**Voice-over:**
> So we used the emergency path. It runs entirely on Ethereum. A flash loan repays the debt first, then sells a slice of Bitcoin to cover it. We did it twice. Each time, back to sixty percent. Total gas: under one thousandth of an ether.

**On-screen text:**
- `① 4 Dec: LTV 75.8% → 60%`
- `② 5 Dec: LTV 69.7% → 60%`
- `Gas < 0.001 ETH`

**Visual:** `assets/chart-ltv.png`. Highlight the two numbered dashed lines in turn. Optional: overlay the two Etherscan transaction pages (links below).

---

## Scene 7: The result (0:48–0:59, 11 s)

**Voice-over:**
> We were never liquidated. And because the vault held dollars through the fall, it came out ahead. One share went from one point zero zero zero zero to one point zero five nine eight Bitcoin. Plus six percent in Bitcoin, while Bitcoin fell thirty point seven percent.

**On-screen text:**
- `Never liquidated`
- `1.0000 → 1.0598 WBTC per share`
- `+6.0% in BTC · BTC −30.7%`
- small: `In USD: vault −26.4% vs BTC −30.7%`

**Visual:** `assets/chart-share-vs-wbtc.png`. Full frame, with the green line and the "Vault share price" legend lit.

---

## Scene 8: What's next (0:59–1:09, 10 s)

**Voice-over:**
> Next, we're proposing a router that loops Reental real-estate tokens on RNT Lend with flash loans. One click in, one click out. It's a proposal, and it's waiting on lending liquidity.

**On-screen text:** `Next: RWA leverage router` · `Proposal · not live`

**Visual:** `assets/Leverage.png`, then `assets/Deleverage.png` (mockups; amounts are illustrative).

---

## Scene 9: Outro (1:09–1:14, 5 s)

**Voice-over:**
> Reental multichain carry vault. Stress-tested on-chain.

**On-screen text:** `Multichain Carry Vault` · `Stress-tested on-chain` · `RNT Vaults`

**Visual:** RNT gradient end card (blue #004dff → green #97ff38 on black), logo centred.

---

**Total:** 74 s, 238 spoken words (about 3.2 words per second; at a slower pace, trim scene 3 first).

---

# Assets

Images are in `assets/` next to this file: `chart-share-vs-wbtc.png` and `chart-ltv.png` (1080×1920), `MainTop.png`, `Main.png`, `Leverage.png`, `Deleverage.png` (1440 wide, mockup screens), `rnt-logo.svg` (end card).

## On-chain transactions

| Deleverage | Time (UTC) | LTV | Etherscan |
|---|---|---|---|
| ① | 2026-12-04 16:51 | 75.79% → 60.00% | https://etherscan.io/tx/0x026eb52b0d2422ce42c38907bc15122280900eef83e68c6a5a1000cac605f87c |
| ② | 2026-12-05 22:07 | 69.72% → 60.00% | https://etherscan.io/tx/0xc9e69cfae7efc42220103c4b2a73b32f42002610c7f6d5458e4f5ecb067ce129 |
