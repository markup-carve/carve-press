import { describe, expect, it } from 'vitest'
import { element } from '@markup-carve/carve/extensions'
import { renderWithStack, type PressExtension } from '../src/render/press-extension.js'
import { tableScrollExtension } from '../src/render/table-scroll.js'

const render = (source: string) => renderWithStack(source, [tableScrollExtension()])

describe('tableScrollExtension', () => {
  it('wraps a table in a keyboard-focusable scroll region', () => {
    const html = render('| a | b |\n')
    expect(html).toContain('<div class="table-scroll" tabindex="0">')
    expect(html).toContain('<table>')
  })

  it('names only captioned tables as regions', () => {
    const captioned = render('| a | b |\n^ Cap & < >\n')
    expect(captioned).toContain(
      '<div class="table-scroll" tabindex="0" role="region" aria-label="Cap &amp; &lt; &gt;">',
    )

    const uncaptioned = render('| a | b |\n')
    expect(uncaptioned).not.toContain('role="region"')
    expect(uncaptioned).not.toContain('aria-label=')
    expect(uncaptioned).not.toContain('aria-labelledby=')
  })

  it('uses a caption id as the region name when one is authored', () => {
    const html = render('| a | b |\n^ [Cap]{#cap-id}\n')
    expect(html).toContain(
      '<div class="table-scroll" tabindex="0" role="region" aria-labelledby="cap-id">',
    )
    expect(html).toContain('<caption><span id="cap-id">Cap</span></caption>')
  })

  it('names a region with the punctuation of its caption', () => {
    expect(render('| a | b |\n^ What\'s new...\n')).toContain('aria-label="What’s new…"')
  })

  it('keeps the panel figure of a table in a figure group', () => {
    const html = render('::: figure {#f}\n| x |\n\n{#t}\n| y |\n:::\n\n| z |\n')
    expect(html.match(/<figure class="carve-figure-panel">\s*<div class="table-scroll"/g)).toHaveLength(2)
    expect(html.match(/class="table-scroll"/g)).toHaveLength(3)
    expect(html).toContain('<table id="t">')
    expect(html.match(/<\/table>\s*<\/div>\s*<\/figure>/g)).toHaveLength(2)
  })

  it('uses a replaced scroll renderer inside a figure group too', () => {
    const custom: PressExtension = {
      name: 'custom-scroll',
      renderers: { 'carve-press.table-scroll': { version: '1', render: () => element('i', [], []) } },
    }
    const html = renderWithStack('::: figure {#f}\n| x |\n:::\n\n| z |\n', [tableScrollExtension(), custom])
    expect(html.match(/<i>/g)).toHaveLength(2)
    expect(html).toContain('carve-figure-panel')
    expect(html).not.toContain('class="table-scroll"')
  })

  it('delegates table rendering to the core renderer', () => {
    const html = render('|={>} H | B | < |\n| a | b | c |\n')
    // The engine scopes header cells: a header cell in a body row is a row
    // header, and the scope rides ahead of the author's own attributes.
    expect(html).toContain('<th scope="row" style="text-align: right;">H</th>')
    expect(html).toContain('<td colspan="2">B</td>')
    expect(html).toContain('<td>a</td><td>b</td><td>c</td>')
  })

  it('names a region after the inserted half of a substitution', () => {
    // 0.2 spells a substitution as a deletion and an insertion (U-069). A
    // reader is told what the table says NOW, not what it used to say.
    const html = render('| a | b |\n^ Price {-/old/-}{+/new/+} now\n')
    expect(html).toContain('role="region" aria-label="Price new now"')
    expect(html).not.toContain('aria-label="Price old now"')
  })

  it('keeps authored table attributes on the table', () => {
    const html = render('{#prices .wide data-x="1&2"}\n| a | b |\n')
    expect(html).toContain('<div class="table-scroll" tabindex="0">')
    expect(html).toContain('<table id="prices" class="wide" data-x="1&amp;2">')
  })
})
