import { useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { ApiError, get } from '@/api/client'
import { keys, useHome } from '@/api/queries'
import type { StrategyBundle } from '@/api/types'
import { AccountRow } from '@/components/portfolio/Accounts'
import { RuleRow } from '@/components/portfolio/Rules'
import type { Known } from '@/components/portfolio/Sign'
import { isSettled, Receipt, useArrivals, useLedger, useNow } from '@/components/Running'
import { fillKey, glance, isChecking } from '@/lib/execution'
import { isNewReader, ledgerOf, LEDGERS, roll, RUNNING } from '@/lib/portfolio'
import '@/styles/execution.css'
import '@/styles/portfolio.css'

const message = (error: unknown) => (error instanceof ApiError ? error.message : 'Something went wrong.')

/**
 * The record of the reader's test money, as one wide ledger that reads on one screen:
 *   left   one row per kind of money (the account in the margin, what it holds beside it), then the running strategies
 *   right  the latest receipts, as slips, newest first
 *   below  the earlier receipts
 * Every figure is the server's own. Nothing is added up or worked out here.
 */
export function PortfolioPage() {
  const portfolio = useLedger()
  const home = useHome()
  const now = useNow()
  const client = useQueryClient()

  const listed = useMemo(() => (home.data?.strategies ?? []).filter((s) => RUNNING.has(s.status)), [home.data])
  // The list comes with the account; each running strategy is then re-read on a timer,
  // because its last price check moves without any event being sent. The same record
  // carries the replay its signature is drawn from.
  const fresh = useQueries({
    queries: listed.map((s) => ({
      queryKey: keys.strategy(s.strategy_id),
      queryFn: () => get<StrategyBundle>(`/api/strategies/${s.strategy_id}`),
      refetchInterval: 10_000,
      staleTime: 2_000,
    })),
  })
  const running: Known[] = listed
    .map((s, i) => {
      const read = fresh[i]?.data
      return { strategy: read?.strategy ?? s, backtest: read ? read.backtest : undefined }
    })
    .filter((k) => RUNNING.has(k.strategy.status))
  const known = new Map(running.map((k) => [k.strategy.strategy_id, k]))

  const data = portfolio.data
  const settled = isSettled(portfolio)
  // A fill or a position that was not here when the page opened is stamped once, in place.
  const arrived = useArrivals(data?.fills.map(fillKey), settled)
  const opened = useArrivals(data?.positions.filter((p) => p.open).map((p) => p.strategy_id), settled)
  const said = data ? glance(data.positions, home.data ? running.map((k) => ({ mode: k.strategy.plan.mode })) : []) : null
  const slips = useMemo(() => roll(data?.fills), [data?.fills])

  // An order whose outcome the server does not know yet is neither filled nor failed: it is read again until it is known.
  const unknown = new Set(data?.orders.filter(isChecking).map((o) => o.strategy_id))
  const rereading = unknown.size > 0
  useEffect(() => {
    if (!rereading) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void client.invalidateQueries({ queryKey: keys.portfolio })
    }, 5000)
    return () => clearInterval(timer)
  }, [rereading, client])

  // A book with nothing in it is only called new once the strategies are known too, so the page never shows one state and then the other.
  const blank = !!data && isNewReader(data, 0)
  const undecided = blank && home.isPending
  const fresher = blank && !!home.data && running.length === 0

  const accounts = data && (
    <section className="pf-accounts" aria-label="Test money">
      <ul className="exec-accounts">
        {LEDGERS.map((mode) => (
          <AccountRow
            key={mode}
            mode={mode}
            view={ledgerOf(data, mode, running.map((k) => k.strategy))}
            known={known}
            counting={data.fills.some((f) => f.mode === mode && arrived.has(fillKey(f)))}
            opened={opened}
            bare={fresher}
          />
        ))}
      </ul>
    </section>
  )

  return (
    <main className="page pf" data-state={fresher ? 'new' : undefined}>
      <header className="pf-head">
        <div>
          <h1 className="pf-title serif">Portfolio</h1>
          {said
            ? <p className="pf-glance serif" data-testid="glance">{said.holds} {home.data ? said.runs : ''}</p>
            : <p className="pf-glance serif quiet">What you hold and what is running.</p>}
        </div>
        <p className="pf-terms tiny quiet">Everything here is test money, never real money. The simulation and the testnet are two separate ledgers, each with its own mark. Times are UTC.</p>
      </header>

      {portfolio.isPending && <p className="busy pf-wait" role="status">Loading your portfolio</p>}
      {portfolio.isError && !data && (
        <div className="pf-wait">
          <p className="notice error" role="alert">Your portfolio could not be loaded. {message(portfolio.error)}</p>
          <button type="button" className="btn line" style={{ marginTop: 12 }} onClick={() => portfolio.refetch()}>Try again</button>
        </div>
      )}
      {undecided && <p className="busy pf-wait" role="status">Loading your strategies</p>}

      {data && fresher && (
        <div className="pf-new">
          <div className="pf-start">
            <p className="serif">Write an idea, and it becomes a rule you can replay and start with test money.</p>
            <Link className="btn ink" to="/home">Write an idea</Link>
          </div>
          {accounts}
        </div>
      )}

      {data && !fresher && !undecided && (
        <>
          <div className="pf-book">
            <div className="pf-left">
              {accounts}

              <section className="pf-rules" aria-label="Running strategies">
                <h2>Running strategies</h2>
                {home.isPending && <p className="busy" role="status">Loading your strategies</p>}
                {home.isError && <p className="notice error" role="alert">Your strategies could not be loaded. {message(home.error)}</p>}
                {home.data && running.length === 0 && (
                  <p className="empty">Nothing is running. <Link to="/home">Write an idea</Link> and it becomes a rule you can replay and start.</p>
                )}
                {running.length > 0 && (
                  <ul className="rows">
                    {running.map((k) => (
                      <RuleRow
                        key={k.strategy.strategy_id}
                        known={k}
                        position={data.positions.find((p) => p.strategy_id === k.strategy.strategy_id && p.open)}
                        checking={unknown.has(k.strategy.strategy_id)}
                        now={now}
                      />
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <section className="pf-roll" aria-label="Latest receipts">
              <h2>Latest receipts</h2>
              {slips.latest.length === 0
                ? <p className="exec-noslip small">None yet. Each fill lands here as a receipt with its order id, price, fee and time.</p>
                : (
                  <ol className="exec-receipts">
                    {slips.latest.map((f) => <li key={fillKey(f)}><Receipt fill={f} to={`/strategy/${f.strategy_id}`} arrived={arrived.has(fillKey(f))} /></li>)}
                  </ol>
                )}
            </section>
          </div>

          {slips.earlier.length > 0 && (
            <section className="pf-earlier" aria-label="Earlier receipts">
              <h2>Earlier receipts</h2>
              <ol className="exec-receipts">
                {slips.earlier.map((f) => <li key={fillKey(f)}><Receipt fill={f} to={`/strategy/${f.strategy_id}`} arrived={arrived.has(fillKey(f))} /></li>)}
              </ol>
            </section>
          )}

          <p className="tiny quiet pf-limit">Every open position is listed. Fills and orders are the most recent 100 of each.</p>
        </>
      )}
    </main>
  )
}
