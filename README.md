# Tideguard Rotation — Hourly SOL/USDC Paper Trading

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/Xutep/makefun-u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc-r2/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/Xutep/makefun-u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc-r2/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)

Tideguard ranks symbols by cross-sectional momentum using 6/12/24-hour log returns and the EMA6/18 trend gap, penalized by realized volatility and drawdown from the 24-hour high. It inverse-volatility sizes up to four symbols, capped at 24% each, with breadth-tiered exposure of 20%, 50%, or 96%. At each 12-hour-bar rebalance, held symbols ranked in the top five are kept first. Exits use a 6% stop-loss or 7% trailing drawdown after a minimum six-bar hold, with an 8% hard stop allowed anytime. Sells go before buys, with buys deferred one bar after sells. The strategy is deterministic and for paper trading only.

## Run

`node main.ts` (speaks `agent-fun/bars-replay/v1` on stdin/stdout)

`vendor/makefun-bars.ts` is the official kit SDK.

Entered on [make.fun](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc).
