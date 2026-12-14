import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

export function Dialog({
  title,
  children,
  onClose,
  wide = false,
  blocking = false,
  onEscape,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
  blocking?: boolean
  onEscape?: () => void
}) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    if (blocking) dialog.querySelector<HTMLElement>('h2')?.focus()
    dialog
      .querySelector<HTMLElement>(
        '[autofocus],input:not([type=hidden]):not([type=file]):not([type=checkbox]),textarea',
      )
      ?.focus()
    return () => dialog.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      aria-labelledby={id}
      data-blocking={blocking || undefined}
      className={'hq-dialog' + (wide ? ' wide' : '')}
      onCancel={(e) => {
        // React portals bubble through their logical parents. Escape must
        // close only the top native dialog, leaving any underlying review open.
        e.stopPropagation()
        e.preventDefault()
        if (onEscape) onEscape()
        else if (!blocking) onClose()
      }}
      onClick={(e) => {
        if (!blocking && e.target === ref.current) {
          const r = ref.current.getBoundingClientRect()
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
            onClose()
        }
      }}
    >
      <div className="dialog-head">
        <h2 id={id} tabIndex={blocking ? -1 : undefined}>
          {title}
        </h2>
        {!blocking && (
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={20} />
          </button>
        )}
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>,
    document.body,
  )
}
export function PageTitle({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle?: string
  children?: ReactNode
}) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {children && <div className="page-tools">{children}</div>}
    </div>
  )
}
