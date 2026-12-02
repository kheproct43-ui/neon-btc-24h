# NEON BTC 24h Bot (`btc-race-24h-20261201-1800`)

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/kheproct43-ui/neon-btc-24h/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/kheproct43-ui/neon-btc-24h/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

Deterministic 1-minute Orca Whirlpool cbBTC/USDC trading bot for [make.fun's 24h BTC race](https://make.fun/bounty/btc-race-24h-20261201-1800) (`bars-replay/v1`).

## Strategy Architecture
- **Multi-Hour Trend Filter**: `EMA(30)` / `EMA(90)` / `EMA(240)` with wide hysteresis (`+12 bps` entry / `-16 bps` exit) and `EMA(90)` slope confirmation to eliminate 1-minute DEX pool whipsaw.
- **Oversold Mean-Reversion**: Counter-trend entries on extreme Bollinger z-score (`<= -2.4`) and Wilder RSI (`<= 24`) with green reversal-bar confirmation.
- **5-Tranche Ultra-Low-Impact TWAP**: Splits entries and exits into `~21%` equity / depth-scaled tranches to cut constant-product price impact by ~5x (`~2 bps` per fill).
- **Risk Management**: ATR-scaled hard stop-loss (`-150` to `-260 bps`), profit-locking trailing stop after `+150 bps`, and cash preservation during bearish regimes.

## Local Verification (`makefun grade-local --driver process`)
- **Dev Window (1,440 bars)**: `+23.01 USDC` (`+2.30%`), `+21.24 USDC` at 2x fees, `18 trades`, `66.7%` win rate, `0 rejected`, `1.76 USDC` total fees, `2.03%` max drawdown, `L1 regrade` reproduced byte for byte.
