# Changelog

## [Unreleased]

## [0.2.4] - 2026-12-31

CarvePress 0.2.4 removes old files from the output folder, writes the right links when clean URLs are off, builds a site with a playground under pnpm, and is built on carve-js 0.2.5.

### Breaking

- CarvePress needs Node.js 20.19 or later, because the HTML parser of Carve 0.2.4 does. Update Node.js before you update the package (#173).
- With `cleanUrls: false`, every written URL names the published file: links, search results, canonical URLs, the sitemap, `llms.txt` and feeds have `/guide.html` where they had `/guide`. Feed readers may show old items again (#161).
- A table with a pasted Markdown separator row (`|---|---|`) stops the build with `markdown-table-separator-row`. Mark the header cells with `|=` and delete that row, or set the rule to `off` in `carve.lint.rules` (#174).
- A page reads at most 1,000 includes; more stop the build. Split such a page (#174).

### Fixes

- `build` and `dev` remove the pages, public files, redirects and assets that an earlier build wrote and the site no longer has. Changed or unknown files stay, and `build` names each removed file. Empty `outDir` once to clear out older leftovers (#166, #167, #171).
- After `srcDir` is renamed, the next build also removes what the old folder left in the output (#170).
- Builds that finish at the same time update the list of written files in turn. One that waits longer than 20 seconds fails and names the lock file (#170).
- A blog under the same path as the site base, such as `/blog/` for both, builds, and its posts are at `/blog/blog/` (#172).
- A site with a playground builds under pnpm. Where a site has its own copy of the Carve engine, the playground uses the version that renders the pages (#173).
- Link validation accepts public files, percent-encoded paths, trailing slashes and `.html` pages as a static host does. External links in the sidebar and in the previous and next links no longer get the site base (#160, #165).
- Pages whose file name contains `%`, `#` or `?` can be linked, and a page named like a public file no longer takes over its links (#161, #171).
- A custom 404 page is linted like any other page, so an existing problem in it now stops the build (#161).
- The copy button keeps strings, spaces and comments as written, and drops only the notation comments that the highlighter used (#159, #165).
- Titles, the outline and search text keep apostrophes, dots and dashes, so `Don't panic` is no longer listed as "Dont panic" (#162).
- An unknown token such as `|constructor|` no longer stops the build, a table in a figure group keeps its panel, and code and comment blocks can show the old `%% @include:` spelling (#162).
- `carve-press new --title` writes titles with a colon or `#` as valid YAML. Blog cards show the first heading of a post without a title, and excerpts show inline code literally (#163).
- `carve-press import` finds the article of an HTML page that uses custom elements such as `main-menu` or a `>` inside an attribute (#159).
- Code keeps its colors when the build runs on a busy machine. If highlighting a line still takes too long, the build names the page and renders it again next time (#169).

### Improvements

- Pages and playground previews use carve-js 0.2.5, which also fixes a denial of service in the HTML parser ([GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)). Its formatter escapes some text differently, so run `carve-press fmt` again if `fmt --check` fails (#174).
- Highlighting uses carve-grammars 0.2.11, which colors more marks in tables and lists (#174).
- A site extension can list the files it writes with `outputs.add`, so a later build removes them too (#166).
- `carve-press routes` lists the routes from `rewrites`, and the preview serves clean URLs that contain a dot (#160).

**Full Changelog**: https://github.com/markup-carve/carve-press/compare/v0.2.3...v0.2.4

## [0.2.3] - 2026-12-19

CarvePress 0.2.3 is built on Carve 0.2.3, lets a site choose its lint rules, and reads frontmatter written under attribute lines.

### Fixes

- `carve-press import` no longer adds a second frontmatter block to an HTML page whose round-trip frontmatter starts with an attribute line, and warns when that frontmatter is in a format the build cannot read (#153).
- The build reads frontmatter under attribute lines (`{#id}` above `---yaml`) as Carve does. A `---toml` block, or a fence right after the closing `---` that used to render an empty page, now fails with a message (#153).

### Improvements

- Highlighting uses carve-grammars 0.2.9, which colors fence and div attribute blocks and follows Carve 0.2.3 (#155).
- Pages and playground previews use Carve 0.2.3. Its eight style lint rules are off by default, so they no longer fail the build (#151).
- `carve.lint.rules` turns lint rules on or off, and `carve.lint.platforms` runs the GitHub platform rules. A rule turned on fails the build at any severity (#152).

**Full Changelog**: https://github.com/markup-carve/carve-press/compare/v0.2.2...v0.2.3

## [0.2.2] - 2026-12-15

CarvePress 0.2.2 is built on Carve 0.2.2 and highlights Carve examples with carve-grammars 0.2.5.

### Fixes

- Carve code fences highlight arrows and dashes more accurately beside other operators and inside braced spans (#149).

### Improvements

- Pages and playground previews use Carve 0.2.2. Markdown imports preserve more list structure, notes, and indented code (#149).

**Full Changelog**: https://github.com/markup-carve/carve-press/compare/v0.2.1...v0.2.2

## [0.2.1] - 2026-12-12

CarvePress builds with the published Carve 0.2.1 engine and shows cleaner blog excerpts.

### Fixes

- A blog post without an `excerpt` shows its first paragraph in the blog index again, without heading markers or Carve inline syntax leaking into the teaser (#137).
- A freshly initialized site builds on Node 20.6+ with a TypeScript config, including a config that imports other project TypeScript files. The supported minimum is now Node 20.6, which has the module loader API required for this fix (#147).

### Improvements

- Blog and feed excerpts read a `summary` key or region (`%% #region summary` to `%% #endregion`), so a post keeps its teaser when it moves between Carve hosts (#137).
- Pages and the playground use the published Carve 0.2.1 engine, including its latest 0.2 rendering rules (#141, #142).
- Carve code fences use the published 0.2.2 grammar for highlighting, including the final 0.2.1 operator scopes and valid `+` attachment hosts ([carve-grammars v0.2.2](https://github.com/markup-carve/carve-grammars/releases/tag/v0.2.2), #144, #145, #146).

**Full Changelog**: https://github.com/markup-carve/carve-press/compare/v0.2.0...v0.2.1

## [0.2.0] - 2026-12-04
Sites build with the Carve 0.2 engine and its rules.

### Breaking

- Pages render with carve-js 0.2. Sources follow the Carve 0.2 syntax, and lint, format and Markdown import use the 0.2 engine calls (#122, #123, #125).
- `carve.extensions` takes `PressExtension` entries: the 0.2 extension bundle (`extensions`, `renderers`, `transforms`) as each factory of `@markup-carve/carve/extensions` returns it, plus an optional `codeBlockRenderer`. 0.1 `CarveExtension` objects no longer load, and an error a renderer throws fails the build (#122).
- `carve.profile` takes only the names `full`, `article`, `comment` or `minimal`. A custom `Profile` object fails the build with an error that names the four profiles (#122, #124).

### Fixes

- A captioned code fence keeps its start number and highlighted lines (#129).

### Improvements

- `carve.linkPolicy` takes the options of the 0.2 `linkPolicy()` extension. Its base host is the host of `hostname`, as the 0.1 profile base host was (#124).
- The playground preview no longer adds a table of contents, section numbers or shifted headings that the page itself does not have (#124).
- A new guide page, Upgrading to Carve 0.2, covers the profile and link policy changes (#124).
- Pages render the late Carve 0.2 syntax: leaf extension lines (`::youtube[ID]`), glued div names (`:::note`) and snippets (#129).

**Full Changelog**: https://github.com/markup-carve/carve-press/compare/v0.1.10...v0.2.0

## [0.1.10] - 2026-11-12

A new project made with `npm init -y` builds on the first try.

### Fixes

- `carve-press.config.ts` loads as an ES module whatever the `type` in `package.json` is. With npm 12's `"type": "commonjs"` the first `build` failed with "Cannot use import statement outside a module", and with no `type` field Node printed a `MODULE_TYPELESS_PACKAGE_JSON` warning (#114, #115).

### Improvements

- Fences highlight with carve-grammars 0.1.24: paths and snake_case words such as `/usr/local/` and `_my_var_` are no longer emphasis, and a block glued to a heading's inline span is colored as attributes (#117).

**Full Changelog**: https://github.com/markup-carve/carve-press/compare/v0.1.9...v0.1.10

## [0.1.9] - 2026-11-12

Sites build with carve-js 0.1.17 and the Carve 0.1.14 rules.

### Breaking

- A page whose first line is a `---` with no closing `---` fails the build: the 0.1.14 engine would read the whole file as frontmatter. Close the block, or write a thematic break as `***` (markup-carve/carve#5016, #107).

### Fixes

- A captioned `{.diff}` fence gets the diff presentation, and its `.line-numbers`, `start` and `hl` apply, now that they sit on the figure (markup-carve/carve#2370, #103).
- Caption markers and caption text in Carve fences use the shared palette's caption colors (#103).
- Lint hints no longer fail the build, and `deprecated-*` findings such as `deprecated-cell-alignment` print as warnings (#105).

### Improvements

- Pages render with `@markup-carve/carve` 0.1.17 and fences highlight with carve-grammars 0.1.23 (#110, #113).
- The default Shiki themes use the shared Carve token colors (#101).

**Full Changelog**: https://github.com/markup-carve/carve-press/compare/v0.1.8...v0.1.9

## [0.1.8] - 2026-10-26

Sites render the spec 0.1.13 task states, and Carve code fences use the current grammar colors.

### Fixes

- Progress `[/]`, blocked `[!]`, and open alias `[_]` task items render with their state (#96).

### Improvements

- Code fences distinguish table alignment, span, and continuation markers (#98).

**Full Changelog**: https://github.com/markup-carve/carve-press/compare/v0.1.7...v0.1.8

## [0.1.7] - 2026-10-23

CSV and TSV fences now use Carve's field and separator colors, including inside Carve fences.

### Fixes

- `csv` and `tsv` fences show separate colors for fields and separators, including when nested in a `carve` fence; the published grammar update keeps those scopes current (#88, #90).
- Generated pages follow the current table span, wrapped attribute, and refused continuation marker rules (#93).

**Full Changelog**: https://github.com/markup-carve/carve-press/compare/v0.1.6...v0.1.7

## [0.1.6] - 2026-10-23

### Breaking

- A site that built on 0.1.5 can fail to build now: build-time lint also checks included files, reporting at their own lines, and the engine's new rules, such as `consumed-key-near-miss` and `continuation-marker-refused`, fail the build like every other lint finding. Run `carve-press check` before deploying (#80).

### Fixes

- An image in a list item, table cell or figure gets the same `loading`, `decoding`, `width` and `height` defaults as one in a paragraph; only top-level paragraphs had them (#82).
- With `dev.incremental`, replacing an image in `publicDir` with one of a different size now re-renders the pages that show it; they kept the old `width` and `height` (#84).
- `carve` fences highlight with `@markup-carve/carve-grammars` 0.1.18, which follows the Carve 0.1.11 continuation rules: a `+` the engine refuses, and `>+` or `>> +`, read as text rather than as a continuation marker, and definition lists are scoped only where the engine opens them (#87).

### Added

- `carve-press check` runs every build check (render, lint, links, nav, route manifest) without writing a build, and exits non-zero on any error (#81).
- `carve-press fmt` formats `.crv` sources with the engine's canonical writer. `--check` lists unformatted files and exits 1; `--align-tables` pads table columns to a shared width (#81).
- `carve-press import` converts a Markdown or HTML site into `.crv` pages, copies the other files into `publicDir`, and reports every finding that lost or degraded content; `--report` writes the full report as JSON (#83).
- `carve-press build` reuses the render of every page whose source, includes, sized images and site configuration are unchanged since the last build. Layout, navigation, feeds and validation still run over all pages. A site whose config adds render extensions renders every page, and `--no-cache` does the same for any site (#84).

### Changed

- Renders with `@markup-carve/carve` 0.1.13. Includes can select a named region with `{{ file.crv@region:name }}`, and an include whose bytes are not UTF-8 fails the build (#80, #79).

## [0.1.5] - 2026-10-14

### Changed

- Renders with `@markup-carve/carve` 0.1.11, so pages follow that engine's readings: table continuation lines, span markers that cannot span, and smart quotes after a dash or a line break (#78).

## [0.1.4] - 2026-10-08

### Fixes

- A spoiler and display math reached the page unstyled, and a tab set rendered as raw radio buttons (#59, #54).
- The base prefix applies to links in every host, not only in prose (#52).
- An insertion and a deletion take paired palette colors in all three blocks (#57).

### Improvements

- The spoiler blur scales with the text it hides (#60).
- A built site carries the engine's runtime only. Its source maps and type declarations were copied into `assets/carve/` as well, which no browser requests: this repository's own site went from 14 MB to 5.1 MB, and `assets/carve/` from 518 files to 130 (#70).
- The engine moves to carve 0.1.10, which compares names case exactly: a cross-reference whose target differs only in case no longer resolves. Lint your content before deploying (#66, #68).

## [0.1.3] - 2026-09-21

### Added

- A `{.diff}` attribute on a language-tagged fence renders its `+`, `-` and
  space markers as `diff-marker` spans and marks changed lines `diff add` or
  `diff remove`, while the code keeps its language highlighting. The default
  theme colors the added and removed lines (#39).

### Changed

- **Breaking:** standard `{{ path }}` directives replace the private
  `%% @include:` syntax. Includes now use the engine's containment, section,
  heading-shift, cycle, warning, and dependency rules. A leftover
  `%% @include:` line fails the build instead of dropping its content, and so
  does an unresolved include (#42).
- The Carve engine moves to 0.1.7 and `carve-grammars` to 0.1.9. The
  grammars correct emphasis, include-directive and reference-definition
  highlighting (#43, #45, #46).

## [0.1.2] - 2026-09-09

### Changed

- The Carve engine moves to 0.1.6 and `carve-grammars` to 0.1.7, both fix-only
  releases. The engine corrects fence, definition and block-opener handling
  nested inside list items, quotes and container bodies, and the grammars
  correct several syntax-highlighting runs that bled past their delimiters.

### Fixed

- **Only `.crv` is discovered, routed and scaffolded** (#30). `.carve` matched
  too, so a site published pages no other tool in the org reads - the spec
  states one extension, and intellij-carve dropped `.carve` in 0.1.2. Rename
  any `.carve` content file; it is no longer a page.
- **`package.json` is importable, so the installed version can be read back**
  (#28). The subpath was not in `exports`, so reading it threw
  `ERR_PACKAGE_PATH_NOT_EXPORTED` - which reads as the package being absent
  rather than the subpath being closed. Only that one file is opened; every
  other path stays refused.

## [0.1.1] - 2026-08-18

### Security

- The Carve engine moves to 0.1.4, a security release. A list-valued URL
  attribute was only probed on its FIRST entry, so
  `srcset="safe.png 1x, javascript:alert(1) 2x"` passed sanitization on the
  second one. Any site built from untrusted Carve should take this release.

### Added

- A skip link as the first tab stop on every page. Reaching the text previously took 23 tab stops through the header and sidebar.

### Changed

- The Carve engine and `carve-grammars` are both ordinary registry ranges (`^0.1.4`) instead of pinned commits, so an install no longer clones anything over git. The grammars pin was kept while the published version was 0.1.3 and the pin led it; `carve-grammars` 0.1.4 has since shipped three commits AHEAD of that pin, including the grammar and serializer fixes, so the range is now an upgrade rather than a downgrade.

### Fixed

- Every page advertised a feed for its locale, but a locale with no posts had no feed written, so the link 404'd. Locale feeds are now always written.
- The mobile menu's links could not be tapped. The nav drawer is nested inside the header, which is a stacking context at mobile widths, so the drawer painted below the scrim however high its own z-index was: every tap landed on the scrim and closed the menu instead of following the link.

## [0.1.0] - 2026-08-03

### Added

- Locale-aware derived outputs: search records carry their locale and the client filters to the reader's, feeds are written per locale with each page linking its own, and sitemap entries carry `hreflang` alternates for translations that exist.
- A scale fixture in `test/perf` covering a 300-page full build and an incremental dev rebuild, asserting work done rather than wall-clock time.

- `robots.txt` is generated, advertising the sitemap when `hostname` is set. `robots: false` disables it, and a `robots.txt` in `publicDir` is never overwritten.

- `rewrites`: publish a page at a route that does not follow its source path, by exact path or directory pattern.
- `islands`: opt-in mount points hydrated by site-supplied ES modules, with `load`, `idle`, or `visible` strategies and the block's own content as the fallback. No client framework is bundled.

- Content-hashed asset filenames, so a deploy is never served from a stale cache. `assets: { hash: false }` restores the plain names.
- Prefix redirects: `'/old/*': '/new/*'` expands against the real route table, one stub per page, while `_redirects` keeps the splat.
- Sitemap entries carry `lastmod` when a page's last-updated time is known.

- `substitutions` config: `|token|` placeholders in prose are replaced at render time, with optional bold, italic, or code formatting. Off unless configured, and never applied inside code.
- `themeConfig.versions`: an opt-in version switcher in the header plus a banner on builds that are not the current version.

- Dogfood documentation site authored in Carve under `docs/`.
- Root `carve-press.config.ts` for GitHub Pages output at `.site`.
- Blog collection, generated tags, RSS feed, sitemap, and `llms.txt`.
- Documentation pages covering setup, configuration, authoring, code blocks, Carve syntax, playground, theme, i18n, blog, deployment, extensions, CLI, config types, and comparison.
- GitHub Pages workflow that builds and tests pull requests, and deploys only pushes to `main` or manual runs.
- Public logo and site CSS overrides for the docs.
- Page `redirectFrom` frontmatter and route manifest rename detection.
- Opt-in `dev.incremental` render reuse for the dev server, with rebuild logs reporting rendered and reused page counts.

### Changed

- The code block copy control is an icon that appears on hover or keyboard focus, so a label no longer covers the first line of code. It stays visible on touch devices, which have no hover.
- README now describes the implemented CLI, quick start, features, and docs site.
- npm scripts include `docs:build`, `docs:dev`, and `docs:serve`.

### Fixed

- Search indexes every page. Records existed only per heading, so a page written without an `##` produced none at all and could not be found, and prose above a page's first heading belonged to no record on any page. Each page now carries a record of its own alongside its sections, and results are deduplicated per page in the client.

- The feed's channel link now carries the site base, so a project site's feed points at the site rather than at the domain root.
- Documentation output no longer collides with compiled TypeScript output because the docs build writes `.site`.
- `.site/` is ignored by Git.
