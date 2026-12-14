import { AccountRow, useAccountFeed } from './AccountRows'
import { itemKey } from '../sync/BrowserDialog'
import { useSync } from '../sync/context'
import { names } from '../sync/bridge'
import { useEffect, useRef, useState } from 'react'
import { MessageCircle, Plus, SlidersHorizontal } from 'lucide-react'
import { useHQ } from '../store'
import { Dialog, PageTitle } from '../ui'
import type { Post } from '../types'
import { BriefPanel, CategoryIcon, RowTitle, TextFilter, Timestamp } from './shared'
import {
  categories,
  defaultFilter,
  feedFilterFromTarget,
  feedFilterTarget,
  feedTabs,
  postsForView,
  type FeedFilter,
} from './model'
import { PostDetail, SaveButton } from './PostDetail'
import { CustomizeFeed } from './FeedPreferences'

export function FeedPanel() {
  const { data, go, open } = useHQ()
  const rows = useAccountFeed()
  const shown = rows.slice(0, 2)
  const posts = postsForView(data.posts, defaultFilter, '', data.feedPreferences)
  return (
    <BriefPanel page="feed" count={posts.length + rows.length}>
      {shown.map((item) => (
        <AccountRow compact key={itemKey(item)} item={item} />
      ))}
      {posts.slice(0, 3 - shown.length).map((post) => (
        <div key={post.id} className="feed-row">
          <CategoryIcon category={post.category} />
          <div className="feed-row-body">
            <RowTitle title={post.title} onClick={() => go('feed', post.id)}>
              {post.source || post.category} · <Timestamp value={post.created} />
            </RowTitle>
          </div>
          <SaveButton post={post} />
        </div>
      ))}
      {!posts.length && !rows.length && (
        <div className="empty">
          <p>Save a link or update to see it here.</p>
          <button className="feed-link" onClick={() => open({ kind: 'post' })}>
            Add an entry
          </button>
        </div>
      )}
    </BriefPanel>
  )
}

function FeedFilters({
  account,
  setAccount,
  filter,
  change,
  query,
  setQuery,
}: {
  account: string
  setAccount: (id: string) => void
  filter: FeedFilter
  change: (patch: Partial<FeedFilter>) => void
  query: string
  setQuery: (value: string) => void
}) {
  const { data } = useHQ()
  const connections = useSync().sources
  const sources = [
    ...new Set(
      data.posts
        .filter((p) => !p.hidden)
        .map((p) => p.source)
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b))
  return (
    <div className="feed-filters">
      <div className="feed-tabs" role="group" aria-label="Feed view">
        {feedTabs.map((tab) => (
          <button key={tab} aria-pressed={filter.tab === tab} onClick={() => change({ tab })}>
            {tab}
          </button>
        ))}
      </div>
      <select
        aria-label="Category"
        value={filter.category}
        onChange={(event) => change({ category: event.target.value as FeedFilter['category'] })}
      >
        <option value="">All categories</option>
        {categories.map((category) => (
          <option key={category}>{category}</option>
        ))}
      </select>
      <select
        aria-label="Source or visibility"
        value={account ? 'sync/' + account : filter.hidden ? 'hidden' : 'source/' + filter.source}
        onChange={(event) => {
          const value = event.target.value
          if (value.startsWith('sync/')) {
            change({
              hidden: false,
              source: '',
              category: '',
              tab: filter.tab === 'Saved' ? 'For you' : filter.tab,
            })
            setAccount(value.slice(5))
            return
          }
          setAccount('')
          change(
            value === 'hidden'
              ? { hidden: true, source: '', tab: 'For you' }
              : { hidden: false, source: value.slice('source/'.length) },
          )
        }}
      >
        <option value="source/">All sources</option>
        {sources.map((source) => (
          <option key={source} value={'source/' + source}>
            {source}
          </option>
        ))}
        {!!connections.length && (
          <optgroup label="Accounts">
            {connections.map((s) => (
              <option key={s.id} value={'sync/' + s.id}>
                {s.label} · {names[s.kind]}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label="Visibility">
          <option value="hidden">Hidden</option>
        </optgroup>
      </select>
      <TextFilter query={query} setQuery={setQuery} label="Search feed" />
    </div>
  )
}

export function Feed() {
  const { data, go, target, open } = useHQ()
  const [query, setQuery] = useState('')
  const [customizing, setCustomizing] = useState(false)
  const [review, setReview] = useState<Post | null>(null)
  useEffect(() => setReview(null), [target])
  const filter = feedFilterFromTarget(target, data.posts)
  const { sources, browse } = useSync()
  const [source, setAccount] = useState('')
  const allowed = !!filter && !filter.category && !filter.hidden && filter.tab !== 'Saved' && !filter.source
  const account = allowed && sources.some((s) => s.id === source) ? source : ''
  const rows = useAccountFeed(allowed, filter?.tab === 'Latest', query, account)
  const lastView = useRef('')
  const list = useRef<HTMLDivElement>(null)
  const returnFocus = useRef('')
  // Preserve unsent comments when moving between an entry and the list.
  // Drafts stay in memory for the current visit to Feed.
  const drafts = useRef(new Map<string, string>())
  useEffect(() => {
    if (!filter) return
    lastView.current = target
    if (!returnFocus.current) return
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>('[data-entry]')
    const source = Array.from(buttons ?? []).find((button) => button.dataset.entry === returnFocus.current)
    returnFocus.current = ''
    if (source) source.focus()
    else list.current?.focus()
  }, [target, filter])

  if (!filter) {
    const comments = target.startsWith('comments/')
    const id = comments ? target.slice('comments/'.length) : target
    const post = data.posts.find((p) => p.id === id)
    const back = () => go('feed', lastView.current)
    if (!post)
      return (
        <div className="empty">
          {review?.id === id && (
            <Dialog title="This post was deleted in another tab." onClose={() => setReview(null)}>
              <div className="actions">
                <button className="btn" onClick={() => setReview(null)}>
                  Close
                </button>
              </div>
            </Dialog>
          )}
          <p>This entry is no longer available.</p>
          <button className="btn" onClick={back}>
            Back to feed
          </button>
        </div>
      )
    return (
      <PostDetail
        review={review}
        setReview={setReview}
        key={id}
        post={post}
        comments={comments}
        back={back}
        drafts={drafts}
      />
    )
  }

  function show(id: string, comments = false) {
    returnFocus.current = id
    go('feed', comments ? 'comments/' + id : id)
  }

  const change = (patch: Partial<FeedFilter>) => {
    if (patch.tab === 'Saved' || patch.hidden || patch.category || patch.source) setAccount('')
    go('feed', feedFilterTarget({ ...filter, ...patch }, data.posts))
  }
  const filtered = Boolean(account || query || target)
  const posts = account ? [] : postsForView(data.posts, filter, query, data.feedPreferences)
  const reset = () => {
    setQuery('')
    setAccount('')
    go('feed')
  }
  return (
    <div className="feed-page">
      <PageTitle title="Feed">
        <button className="btn" onClick={() => setCustomizing(true)}>
          <SlidersHorizontal size={17} />
          Customize
        </button>
        <button className="btn primary" onClick={() => open({ kind: 'post' })}>
          <Plus size={17} />
          Add entry
        </button>
      </PageTitle>
      {customizing && <CustomizeFeed close={() => setCustomizing(false)} />}
      <div className="feed-reading-list" ref={list} tabIndex={-1}>
        <FeedFilters {...{ filter, change, query, setQuery, account, setAccount }} />
        {filtered && (
          <div className="feed-filter-info">
            <span role="status">
              {rows.length > 0 && 'Showing '}
              {posts.length + rows.length} {filter.hidden && 'hidden '}
              {posts.length + rows.length === 1 ? 'entry' : 'entries'}
            </span>
            <button className="feed-link" onClick={reset}>
              Clear filters
            </button>
          </div>
        )}
        {filter.tab === 'For you' && !!rows.length && (
          <section className="feed-accounts" aria-label="From your accounts">
            <header className="sync-heading">
              <h2>From your accounts</h2>
              <button className="feed-link" onClick={() => browse(account, query)}>
                Browse all
              </button>
            </header>
            {rows.map((item) => (
              <AccountRow key={itemKey(item)} item={item} />
            ))}
          </section>
        )}
        {(filter.tab === 'Latest' && rows.length
          ? [...posts, ...rows].sort(
              (a, b) =>
                ('at' in b ? b.at : Date.parse(b.created)) - ('at' in a ? a.at : Date.parse(a.created)),
            )
          : posts
        ).map((post) =>
          'at' in post ? (
            <AccountRow key={itemKey(post)} item={post} />
          ) : (
            <article className="feed-row feed-entry" key={post.id}>
              <CategoryIcon category={post.category} />
              <div className="feed-row-body">
                <div className="feed-caption">
                  {post.source || 'Local entry'} · {post.category} · <Timestamp value={post.created} />
                </div>
                <h2>
                  <button className="feed-title" data-entry={post.id} onClick={() => show(post.id)}>
                    {post.title}
                  </button>
                </h2>
                {post.body && <p className="feed-excerpt">{post.body}</p>}
              </div>
              <div className="feed-entry-actions">
                <SaveButton post={post} />
                <button
                  className="icon-btn"
                  title="Comments"
                  onClick={() => show(post.id, true)}
                  aria-label={
                    post.comments.length +
                    (post.comments.length === 1 ? ' comment on ' : ' comments on ') +
                    post.title
                  }
                >
                  <MessageCircle size={17} />
                  {post.comments.length}
                </button>
              </div>
            </article>
          ),
        )}
        {!posts.length && !rows.length && (
          <div className="empty">
            <p>
              {query || filter.source || filter.category
                ? 'No entries match these filters.'
                : filter.hidden
                  ? 'No hidden entries.'
                  : filter.tab === 'Saved'
                    ? 'Use the bookmark on an entry to save it here.'
                    : 'Save links and updates here. You choose what goes into your feed.'}
            </p>
            {!filtered && (
              <button className="btn" onClick={() => open({ kind: 'post' })}>
                Add an entry
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
