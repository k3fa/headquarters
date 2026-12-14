import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import {
  ArrowLeft,
  Bookmark,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  Mail,
  MailOpen,
  Pencil,
  Trash2,
} from 'lucide-react'
import { useHQ } from '../store'
import { recordVersion, useRecordConflict } from '../recordConflict'
import type { Post } from '../types'
import { Dialog } from '../ui'
import { safeUrl, uid } from '../utils'
import { Timestamp } from './shared'

function useEditPost(id: string) {
  const { update } = useHQ()
  return (edit: (entry: Post) => void, action?: string) => {
    update(
      (draft) => {
        const entry = draft.posts.find((p) => p.id === id)
        if (entry) edit(entry)
      },
      action,
      'feed',
    )
  }
}

export function SaveButton({ post, labeled = false }: { post: Post; labeled?: boolean }) {
  const edit = useEditPost(post.id)
  const { toast } = useHQ()
  const label = post.saved ? 'Remove from saved' : 'Save entry'
  function toggle() {
    edit(
      (entry) => {
        entry.saved = !post.saved
      },
      (post.saved ? 'Removed bookmark from' : 'Saved') + ' “' + post.title + '”',
    )
    toast(post.saved ? 'Removed from saved' : 'Entry saved', () => {
      edit(
        (entry) => {
          entry.saved = post.saved
        },
        'Restored bookmark setting for “' + post.title + '”',
      )
    })
  }
  return (
    <button
      onClick={toggle}
      className={(labeled ? 'btn' : 'icon-btn') + ' feed-save'}
      title={label}
      aria-label={(labeled && post.saved ? 'Saved ' : 'Save ') + post.title}
      aria-pressed={post.saved}
    >
      <Bookmark size={17} fill={post.saved ? 'currentColor' : 'none'} />
      {labeled && (post.saved ? 'Saved' : 'Save')}
    </button>
  )
}

type DeleteReview = { review: Post | null; setReview: (post: Post | null) => void }
function MoreActions({ post, back, review, setReview }: { post: Post; back: () => void } & DeleteReview) {
  const { open, update, toast, ensureCurrent } = useHQ()
  const edit = useEditPost(post.id)
  const [expanded, setExpanded] = useState(false)
  const stale = review && recordVersion(review) !== recordVersion(post)
  const menu = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()
  useEffect(() => {
    if (!expanded) return
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setExpanded(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [expanded])

  function toggleHidden() {
    edit(
      (entry) => {
        entry.hidden = !post.hidden
      },
      (post.hidden ? 'Restored' : 'Hid') + ' “' + post.title + '”',
    )
    back()
    toast(post.hidden ? 'Entry restored to your feed' : 'Entry hidden', () => {
      edit(
        (entry) => {
          entry.hidden = post.hidden
        },
        (post.hidden ? 'Hid' : 'Restored') + ' “' + post.title + '”',
      )
    })
  }

  function remove() {
    if (!review || stale || !ensureCurrent()) return
    update(
      (draft) => {
        draft.posts = draft.posts.filter((p) => p.id !== post.id)
      },
      'Deleted “' + post.title + '”',
      'feed',
    )
    setReview(null)
    back()
    toast('Entry deleted')
  }

  return (
    <div
      ref={menu}
      className="feed-more"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && expanded) {
          setExpanded(false)
          button.current?.focus()
        }
      }}
    >
      <button
        className="icon-btn"
        ref={button}
        aria-label="More actions"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        onClick={() => setExpanded(!expanded)}
      >
        <Ellipsis size={20} />
      </button>
      {expanded && (
        <div className="panel feed-more-list" id={id}>
          <button onClick={toggleHidden}>
            {post.hidden ? <Eye size={16} /> : <EyeOff size={16} />}
            {post.hidden ? 'Unhide entry' : 'Hide entry'}
          </button>
          <button
            onClick={() => {
              setExpanded(false)
              button.current?.focus()
              open({ kind: 'post', id: post.id })
            }}
          >
            <Pencil size={16} />
            Edit entry
          </button>
          <button
            onClick={() => {
              setExpanded(false)
              button.current?.focus()
              setReview(post)
            }}
          >
            <Trash2 size={16} />
            Delete entry
          </button>
        </div>
      )}
      {review && (
        <Dialog title="Delete entry?" onClose={() => setReview(null)}>
          {stale ? (
            <p role="alert" className="error">
              This post or its comments changed in another tab. Review the latest version before deleting.
            </p>
          ) : (
            <p className="feed-confirm">
              This will permanently delete “{post.title}” and its local comments.
            </p>
          )}
          <div className="actions">
            <button className="btn" onClick={() => setReview(null)}>
              Cancel
            </button>
            {stale && (
              <button className="btn" onClick={() => setReview(null)}>
                Review changes
              </button>
            )}
            <button className="btn danger" disabled={!!stale} onClick={remove}>
              Delete entry
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

type Comment = Post['comments'][number]

function CommentRow({
  comment,
  post,
  original,
  onEdit,
  deleted,
}: {
  comment: Comment
  post: Post
  original?: Comment
  onEdit: (item?: Comment) => void
  deleted: boolean
}) {
  const { toast, ensureCurrent } = useHQ()
  const edit = useEditPost(post.id)
  const [draft, setDraft] = useState<string | null>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  function begin() {
    onEdit(comment)
    setDraft(comment.text)
  }
  const conflict = useRecordConflict(
    deleted ? undefined : comment,
    finish,
    'comment',
    begin,
    recordVersion(original ?? comment),
  )
  function finish() {
    onEdit()
    setDraft(null)
    requestAnimationFrame(() => editButton.current?.focus())
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!conflict.check()) return
    const text = draft?.trim()
    if (!text) return
    if (text !== comment.text) {
      edit(
        (entry) => {
          const note = entry.comments.find((c) => c.id === comment.id)
          if (note) note.text = text
        },
        'Edited a comment on “' + post.title + '”',
      )
    }
    finish()
    toast('Comment updated')
  }
  function remove() {
    if (!ensureCurrent()) return
    const index = post.comments.findIndex((c) => c.id === comment.id)
    edit(
      (entry) => {
        entry.comments = entry.comments.filter((c) => c.id !== comment.id)
      },
      'Deleted a comment on “' + post.title + '”',
    )
    toast('Comment deleted', () => {
      edit(
        (entry) => {
          if (!entry.comments.some((c) => c.id === comment.id)) entry.comments.splice(index, 0, comment)
        },
        'Restored a comment on “' + post.title + '”',
      )
    })
  }
  return (
    <div className="feed-comment">
      <div className="feed-caption">
        You · <Timestamp value={comment.created} full />
      </div>
      {draft === null ? (
        <>
          <p>{comment.text}</p>
          <div className="feed-comment-actions">
            <button className="feed-link" ref={editButton} onClick={begin}>
              Edit
            </button>
            <button className="feed-link" onClick={remove}>
              Delete
            </button>
          </div>
        </>
      ) : (
        <form data-draft="comment" onSubmit={save}>
          <textarea
            aria-label="Edit comment"
            rows={3}
            value={draft}
            autoFocus
            maxLength={100000}
            onChange={(event) => setDraft(event.target.value)}
          />
          {conflict.notice}
          {!conflict.stale && (
            <div className="actions">
              <button type="button" className="btn" onClick={finish}>
                Cancel
              </button>
              <button className="btn primary" disabled={!draft.trim()}>
                Save comment
              </button>
            </div>
          )}
        </form>
      )}
    </div>
  )
}

type Drafts = RefObject<Map<string, string>>

function Comments({ post, jump, drafts }: { post: Post; jump: boolean; drafts: Drafts }) {
  const edit = useEditPost(post.id)
  const { toast, ensureCurrent } = useHQ()
  // Keep mounted editors even if the corresponding comment disappears.
  const [editing, setEditing] = useState(new Map<string, Comment>())
  const ids = new Set(post.comments.map((item) => item.id))
  const rows = [...post.comments, ...Array.from(editing.values()).filter((item) => !ids.has(item.id))]
  const [text, setText] = useState(() => drafts.current.get(post.id) ?? '')
  const input = useRef<HTMLTextAreaElement>(null)
  const full = post.comments.length >= 10000
  useEffect(() => {
    if (!jump) return
    const frame = requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [jump])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!text.trim() || full || !ensureCurrent()) return
    edit(
      (entry) => {
        entry.comments.push({ id: uid(), text: text.trim(), created: new Date().toISOString() })
      },
      'Commented on “' + post.title + '”',
    )
    drafts.current.delete(post.id)
    setText('')
    input.current?.focus()
    toast('Comment saved locally')
  }
  return (
    <section className="feed-comments" aria-label="Comments">
      <h2>Comments ({post.comments.length})</h2>
      <p className="muted">Comments stay in this workspace.</p>
      {rows.map((comment) => (
        <CommentRow
          key={comment.id}
          {...{ comment, post }}
          deleted={!ids.has(comment.id)}
          original={editing.get(comment.id)}
          onEdit={(item) =>
            setEditing((previous) => {
              const next = new Map(previous)
              if (item) next.set(item.id, item)
              else next.delete(comment.id)
              return next
            })
          }
        />
      ))}
      <form data-draft={text ? 'comment' : undefined} onSubmit={submit}>
        <textarea
          aria-label="Add a comment"
          placeholder="Write a local comment…"
          ref={input}
          rows={3}
          maxLength={100000}
          value={text}
          onChange={(event) => {
            const value = event.target.value
            if (value) drafts.current.set(post.id, value)
            else drafts.current.delete(post.id)
            setText(value)
          }}
        />
        {full && (
          <p role="alert" className="feed-error">
            Delete a comment before adding another.
          </p>
        )}
        <div className="actions">
          <button className="btn primary" disabled={!text.trim() || full}>
            Add comment
          </button>
        </div>
      </form>
    </section>
  )
}

export function PostDetail({
  post,
  comments,
  back,
  drafts,
  review,
  setReview,
}: {
  post: Post
  comments: boolean
  back: () => void
  drafts: Drafts
} & DeleteReview) {
  const edit = useEditPost(post.id)
  const heading = useRef<HTMLHeadingElement>(null)
  const marked = useRef(false)
  const url = safeUrl(post.url)
  useEffect(() => {
    if (marked.current) return
    marked.current = true
    if (!post.read)
      edit((entry) => {
        entry.read = true
      })
  }, [post.read, edit])
  useEffect(() => {
    if (comments) return
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: 0 })
      heading.current?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [comments])

  return (
    <article className="feed-detail">
      <button className="feed-link" onClick={back}>
        <ArrowLeft size={16} />
        Back to feed
      </button>
      <h1 tabIndex={-1} ref={heading}>
        {post.title}
      </h1>
      <div className="feed-caption">
        {post.source || 'Local entry'} · {post.category} · <Timestamp value={post.created} full />
        {post.hidden && ' · Hidden'}
      </div>
      <div className="feed-detail-actions">
        <SaveButton post={post} labeled />
        <button
          className="btn"
          onClick={() =>
            edit((entry) => {
              entry.read = !post.read
            })
          }
        >
          {post.read ? <Mail size={16} /> : <MailOpen size={16} />}
          {post.read ? 'Mark unread' : 'Mark read'}
        </button>
        <MoreActions {...{ post, back, review, setReview }} />
      </div>
      {post.body && <div className="feed-text">{post.body}</div>}
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer" className="feed-link">
          Open source <ExternalLink size={15} />
        </a>
      )}
      <Comments post={post} jump={comments} drafts={drafts} />
    </article>
  )
}
