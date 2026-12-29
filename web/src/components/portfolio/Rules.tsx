import { Link } from 'react-router-dom'
import type { Position } from '@contract'
import { Mark } from '@/components/Mark'
import { distanceLine, runningHeadline } from '@/components/Running'
import { ago } from '@/lib/execution'
import { planText } from '@/lib/plan'
import { heldLine } from '@/lib/portfolio'
import { modeMark, modeName } from '@/lib/status'
import { Sign, type Known } from './Sign'

/**
 * One running strategy: its signature and its sentence, with its state at the end of the line so
 * the states read down one column; under it, which kind of money it runs on and where it stands,
 * in the server's words. The whole name is one link to the strategy.
 */
export function RuleRow({ known, position, checking, now }: {
  known: Known
  position: Position | undefined
  /** True while the venue is being asked what became of one of its orders. */
  checking: boolean
  now: number
}) {
  const strategy = known.strategy
  const mode = strategy.plan.mode
  const check = strategy.last_check
  const where = distanceLine(strategy)
  const waiting = strategy.status === 'ACTIVE' || strategy.status === 'PAUSED'
  // Where it stands, a sentence at a time: how far the price is from its line, when that was last checked, what it holds.
  const told = [
    waiting && where ? `${where}.` : '',
    waiting ? (check ? `Last checked ${ago(check.time, now)}.` : 'Waiting for the first price check.') : '',
    position ? heldLine(position, strategy.plan, now) : '',
  ].filter(Boolean)
  // An order whose outcome is not known is neither filled nor failed, whatever the strategy's own state says.
  const head = checking ? { label: 'Checking with the venue', tone: 'waiting' as const } : runningHeadline(strategy)
  return (
    <li className="pf-rule" data-status={strategy.status} data-mode={mode} data-tone={head.tone}>
      <Link className="pf-rule-name" to={`/strategy/${strategy.strategy_id}`}>
        <Sign known={known} />
        <span className="pf-rule-title serif">{planText(strategy.plan)}</span>
      </Link>
      <p className="pf-rule-state">{head.label}.</p>
      <p className="pf-rule-meta num">
        <Mark kind={modeMark(mode)}>{mode === 'Watch' ? 'Nothing will be bought' : modeName[mode]}</Mark><span className="sr">.</span>{' '}
        {told.join(' ')}
      </p>
    </li>
  )
}
