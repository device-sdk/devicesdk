---
"@devicesdk/server": minor
---

Make the built-in docs search section-aware and add `devicesdk_docs_read`.

- The FTS5 index is now chunked by h2/h3 section (`path`, `title`, `heading`,
  `anchor`, `level`, section markdown) instead of one row per page, with
  github-slugger anchors that match the live Astro site. Identifier forms
  (`device_id`, `set_gpio_state`, `setGpioState`, "set gpio state") are indexed
  together, "Related"/"See also" link lists are kept out of results, and bm25
  weights title 10 / heading 5 / content 1.
- `devicesdk_docs_search` returns deduplicated sections with path, anchor, URL,
  heading, snippet and score; `limit` is configurable (1-20, default 8) and
  `offset` paginates.
- New `devicesdk_docs_read(path, anchor?)` returns the original section or page
  markdown (capped at 32,000 characters) with actionable `not_found` /
  `anchor_not_found` errors and suggestions.
- New MCP resources `devicesdk://docs/index` and `devicesdk://docs/{path}`.
- Zero-result queries are counted and logged (normalised, truncated to 80
  chars, rate-limited) as `docs_search_zero_results` to guide docs work.
