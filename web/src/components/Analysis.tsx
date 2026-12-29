import { useId } from 'react'
import { Link } from 'react-router-dom'
import type { Analysis as AnalysisData } from '@contract'
import '@/styles/analysis.css'

const possessive = (name: string) => `${name}\u2019s`

/**
 * The research view the API attaches to ideas, strategies, replays and explanations:
 * the reader's chosen investor's published method applied to this idea. It is a method,
 * not a person speaking, and the block always says who wrote it.
 */
export function Analysis({ analysis, compact = false, counter = true }: {
  analysis: AnalysisData | null | undefined
  compact?: boolean
  /** False where the page around it already sets out the case against, so it is not said twice. */
  counter?: boolean
}) {
  const id = useId()
  if (!analysis) return null
  const own = analysis.investor === 'Custom'
  const who = own ? 'your own approach' : `${possessive(analysis.investor)} method`
  const author = analysis.source === 'Agno' ? 'the language model' : 'fixed rules'

  return (
    <section className="ana" aria-labelledby={id} data-compact={compact ? '' : undefined}>
      <h2 id={id}>{own ? 'Against your own approach' : `Through ${who}`}</h2>
      <p className="ana-ask">{analysis.question}</p>
      <p className="small ana-summary">{analysis.summary}</p>

      {!compact && analysis.checks.length > 0 && (
        <>
          <h3>Check before you act</h3>
          <ul className="ana-list">
            {analysis.checks.map((check) => <li key={check}>{check}</li>)}
          </ul>
        </>
      )}

      {counter && (
        <>
          <h3>The case against</h3>
          <p className="small">{analysis.counterargument}</p>
        </>
      )}

      <details className="ana-more">
        <summary>What this method looks at, and where it comes from</summary>
        <dl className="ana-facts">
          {analysis.lens ? (<><dt>Lens</dt><dd>{analysis.lens}</dd></>) : null}
          {analysis.horizon ? (<><dt>Horizon</dt><dd>{analysis.horizon}</dd></>) : null}
          {analysis.indicators.length > 0 && (
            <>
              <dt>Worth looking up</dt>
              <dd>
                {analysis.indicators.join('; ')}.
                <span className="quiet"> These are things to investigate. Inkling does not have this data and has not checked it.</span>
              </dd>
            </>
          )}
          {analysis.sources.length > 0 && (
            <>
              <dt>Sources</dt>
              <dd>
                <ul className="ana-sources">
                  {analysis.sources.map((s) => (
                    <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer noopener">{s.title}</a> <span className="quiet">opens the original</span></li>
                  ))}
                </ul>
              </dd>
            </>
          )}
        </dl>
      </details>

      <p className="tiny quiet ana-foot">
        Written by {author} from {own ? 'the approach saved in your profile' : `${possessive(analysis.investor)} published approach`}.
        {own ? '' : ` These are not ${possessive(analysis.investor)} words, and nobody named here has a connection to Inkling.`} Not advice.{' '}
        <Link to="/onboarding?step=investor">Change whose method is used</Link>
      </p>
    </section>
  )
}
