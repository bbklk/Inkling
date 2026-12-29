import { describe, expect, it } from 'vitest'
import { AUTHORS, REPLIES, STAGE, TALKS, ago, authorOf, repliesTo, talkMatches, talkOf, talksAbout } from './community'
import { EXAMPLE_CAPITAL, REPLY_MAX, exampleFee, plain, useSquare } from './mine'

describe('the cast and the script', () => {
  it('has the size the square was asked for', () => {
    expect(AUTHORS).toHaveLength(20)
    expect(TALKS).toHaveLength(12)
    expect(REPLIES.length).toBeGreaterThanOrEqual(40)
    expect(REPLIES.length).toBeLessThanOrEqual(50)
    expect(STAGE.length).toBeGreaterThanOrEqual(4)
    expect(STAGE.length).toBeLessThanOrEqual(6)
  })

  it('gives every person, view and reply an id of its own', () => {
    for (const ids of [AUTHORS.map((a) => a.id), TALKS.map((t) => t.id), REPLIES.map((r) => r.id), AUTHORS.map((a) => a.strategy)]) {
      expect(new Set(ids).size).toBe(ids.length)
    }
  })

  it('only refers to people and views that exist', () => {
    for (const talk of TALKS) expect(authorOf(talk.author), talk.id).toBeDefined()
    for (const r of REPLIES) {
      expect(talkOf(r.talk), r.id).toBeDefined()
      expect(authorOf(r.author), r.id).toBeDefined()
    }
    for (const place of STAGE) expect(talkOf(place.talk), place.talk).toBeDefined()
  })

  it('ties a view about a strategy to the strategy its own author posted', () => {
    for (const talk of TALKS) if (talk.strategy) expect(authorOf(talk.author)!.strategy, talk.id).toBe(talk.strategy)
    expect(talksAbout('demo-1').map((t) => t.id)).toEqual(['who-powers-it'])
    expect(talksAbout('demo-3')).toEqual([])
  })

  it('has every reply come after its view, in the order it is read', () => {
    for (const talk of TALKS) {
      let before = talk.minutesAgo
      for (const r of repliesTo(talk.id)) {
        expect(r.minutesAgo, r.id).toBeLessThan(before)
        before = r.minutesAgo
      }
    }
  })

  it('opens each of the three example views with its example answer', () => {
    const first = (title: string) => repliesTo(TALKS.find((t) => t.title === title)!.id)[0]!.text
    expect(first('If AI keeps growing, who powers it?')).toBe('Utilities are regulated. More demand may not mean higher margins.')
    expect(first('I buy ETH after a 5% dip.')).toBe('Five percent from the daily open or the weekly high?')
    expect(first('I\u2019d rather own the biotech basket.')).toBe('How much of it depends on just one trial result?')
  })

  it('places the people left to right inside the stage', () => {
    const places = STAGE.map((p) => p.at)
    expect([...places].sort((a, b) => a - b)).toEqual(places)
    for (const at of places) { expect(at).toBeGreaterThan(0); expect(at).toBeLessThan(1) }
  })

  it('never tells the reader what to do with money, and keeps every line short', () => {
    const lines = [...TALKS.flatMap((t) => [t.title, t.body]), ...REPLIES.map((r) => r.text)]
    for (const line of lines) {
      expect(line).not.toMatch(/\byou should\b|\bguarantee|\bcan(no|')t lose\b|\bwill (go up|double|moon)\b|\bbuy now\b/i)
      expect(line.length, line).toBeLessThanOrEqual(260)
    }
    for (const t of TALKS) expect(t.title.length, t.title).toBeLessThanOrEqual(40)
  })

  it('says how long ago in plain words', () => {
    expect([0.4, 1, 12, 60, 190, 1440, 1560, 4420].map(ago)).toEqual(['just now', '1 minute ago', '12 minutes ago', '1 hour ago', '3 hours ago', 'yesterday', 'yesterday', '3 days ago'])
  })

  it('finds a view by its words, its author or what the author is like', () => {
    const found = (text: string) => TALKS.filter((t) => talkMatches(t, text)).map((t) => t.id)
    expect(found('biotech')).toEqual(['biotech-basket'])
    expect(found('pendulumdesk')).toEqual(['measure-from'])
    expect(found('habitual saver')).toEqual(['four-small-buys'])
    expect(found('')).toHaveLength(12)
    expect(found('zzzz')).toEqual([])
  })
})

describe('what the reader adds', () => {
  it('keeps plain text, folded and cut to length', () => {
    expect(plain('  two\n\n lines\tand   spaces ', 280)).toBe('two lines and spaces')
    expect(plain('x'.repeat(400), REPLY_MAX)).toHaveLength(REPLY_MAX)
    expect(plain('   ', 280)).toBe('')
  })

  it('keeps each account\u2019s replies, likes and posts apart', () => {
    const square = useSquare.getState()
    square.reply('sam_a', 'who-powers-it', 'Which lines get approved first?')
    square.reply('sam_a', 'who-powers-it', '   ')
    square.like('sam_a', 'who-powers-it')
    const id = square.publish('sam_a', { title: 'ETH on a dip ', body: 'A sharp drop tends to be bought back.', feePct: '1' })
    const { byUser } = useSquare.getState()
    expect(byUser.sam_a!.replies.map((r) => r.text)).toEqual(['Which lines get approved first?'])
    expect(byUser.sam_a!.likes).toEqual(['who-powers-it'])
    expect(byUser.sam_a!.talks).toMatchObject([{ id, title: 'ETH on a dip', feePct: '1' }])
    expect(byUser.alex_b).toBeUndefined()

    square.like('sam_a', 'who-powers-it')
    square.unreply('sam_a', byUser.sam_a!.replies[0]!.id)
    square.unpublish('sam_a', id)
    expect(useSquare.getState().byUser.sam_a).toEqual({ replies: [], likes: [], talks: [], followed: [] })
  })

  it('works the example fee as the brief does: $1,000 at 1% is $10 a year, about $0.0274 a day', () => {
    expect(EXAMPLE_CAPITAL).toBe(1000)
    const fee = exampleFee('1', 1)
    expect(fee.capital).toBe(1000)
    expect(fee.perYear).toBe(10)
    expect(fee.perDay.toFixed(4)).toBe('0.0274')
    expect(exampleFee('0.5', 1).perYear).toBe(5)
    expect(exampleFee('2', 0)).toEqual({ capital: 0, perYear: 0, perDay: 0 })
  })

  it('puts the example follower only on a post the reader made, and takes it away with the post', () => {
    const square = useSquare.getState()
    square.simulate('sam_c', 'who-powers-it', true)
    expect(useSquare.getState().byUser.sam_c?.followed ?? []).toEqual([])
    const id = square.publish('sam_c', { title: 'Buy the quiet week', body: '', feePct: '1' })
    square.simulate('sam_c', id, true)
    square.simulate('sam_c', id, true)
    expect(useSquare.getState().byUser.sam_c!.followed).toEqual([id])
    expect(useSquare.getState().byUser.alex_d).toBeUndefined()
    square.unpublish('sam_c', id)
    expect(useSquare.getState().byUser.sam_c!.followed).toEqual([])
  })
})
