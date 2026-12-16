"use client"

import React, { useEffect, useRef, useState, useCallback } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import UnderlineExtension from '@tiptap/extension-underline'
import HighlightExtension from '@tiptap/extension-highlight'
import LinkExtension from '@tiptap/extension-link'
import ImageExtension from '@tiptap/extension-image'
import TaskListExtension from '@tiptap/extension-task-list'
import TaskItemExtension from '@tiptap/extension-task-item'
import { Table as TiptapTable } from '@tiptap/extension-table'
import { TableRow as TiptapTableRow } from '@tiptap/extension-table-row'
import { TableHeader as TiptapTableHeader } from '@tiptap/extension-table-header'
import { TableCell as TiptapTableCell } from '@tiptap/extension-table-cell'
import {
  Bold, Italic, Underline as UnderlineIcon, List, CheckSquare,
  Heading1, Heading2, Heading3, Highlighter, Quote, Code, Undo2, Redo2,
  Eraser, Image as ImageIcon, Table as TableIcon, Link as LinkIcon,
  X
} from 'lucide-react'
import { Button } from '@/design-system'

const CustomImage = ImageExtension.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        renderHTML: attributes => {
          if (!attributes.width) return {}
          return {
            width: attributes.width,
            style: `width: ${attributes.width}; max-height: 500px; object-fit: contain; display: block;`
          }
        }
      }
    }
  }
})

export interface RichTextEditorProps {
  value: string
  onChange: (html: string) => void
  placeholder?: string
  className?: string
  minHeight?: string
  editable?: boolean
  onFocus?: () => void
  onBlur?: () => void
  onImageUploadRequested?: () => void
  autoFocus?: boolean
}

export const RichTextEditor: React.FC<RichTextEditorProps> = ({
  value,
  onChange,
  placeholder = 'Start writing...',
  className = '',
  minHeight = '300px',
  editable = true,
  onFocus,
  onBlur,
  onImageUploadRequested,
  autoFocus = false,
}) => {
  const [selectedImageNode, setSelectedImageNode] = useState<{ element: HTMLImageElement; pos: number } | null>(null)
  const lastValueRef = useRef(value)

  const handleEditorFocus = useCallback(() => {
    onFocus?.()
  }, [onFocus])

  const handleEditorBlur = useCallback(() => {
    onBlur?.()
  }, [onBlur])

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3],
        },
      }),
      UnderlineExtension,
      HighlightExtension.configure({ multicolor: true }),
      LinkExtension.configure({
        openOnClick: false,
        HTMLAttributes: {
          class: 'text-[var(--color-primary)] hover:underline cursor-pointer',
        },
      }),
      CustomImage.configure({
        HTMLAttributes: {
          class: 'my-4 rounded-lg border border-[var(--color-border)] shadow-xs transition-transform hover:scale-[1.01]',
          style: 'max-height: 500px; object-fit: contain; display: block;',
        },
      }),
      TaskListExtension,
      TaskItemExtension.configure({
        nested: true,
      }),
      TiptapTable.configure({
        resizable: true,
        HTMLAttributes: {
          class: 'border-collapse border border-[var(--color-border)] my-4 w-full text-sm',
        },
      }),
      TiptapTableRow.configure({
        HTMLAttributes: {
          class: 'border-b border-[var(--color-border)]',
        },
      }),
      TiptapTableHeader.configure({
        HTMLAttributes: {
          class: 'border border-[var(--color-border)] bg-[var(--color-bg-subtle)] p-2.5 font-bold text-left',
        },
      }),
      TiptapTableCell.configure({
        HTMLAttributes: {
          class: 'border border-[var(--color-border)] p-2.5 text-left',
        },
      }),
    ],
    content: value,
    editable,
    autofocus: autoFocus,
    immediatelyRender: false,
    onFocus: handleEditorFocus,
    onBlur: handleEditorBlur,
    onUpdate: ({ editor }) => {
      const html = editor.getHTML()
      lastValueRef.current = html
      onChange(html)
    },
    editorProps: {
      attributes: {
        'data-placeholder': placeholder,
        placeholder,
      },
      handleClick: (_view, pos, event) => {
        const target = event.target as HTMLElement
        if (target.tagName === 'IMG') {
          setSelectedImageNode({
            element: target as HTMLImageElement,
            pos
          })
          return true
        } else {
          setSelectedImageNode(null)
        }
      },
    }
  })

  // Synchronize incoming value changes safely (without clobbering active typing)
  useEffect(() => {
    if (!editor) return
    if (value !== lastValueRef.current && value !== editor.getHTML()) {
      editor.commands.setContent(value || '<p></p>', { emitUpdate: false })
      lastValueRef.current = value
    }
  }, [value, editor])

  // Synchronize editable prop
  useEffect(() => {
    if (editor) {
      editor.setEditable(editable)
    }
  }, [editable, editor])

  const resizeSelectedImage = (width: string) => {
    if (!selectedImageNode || !editor) return
    editor.commands.focus()
    editor.commands.command(({ tr }) => {
      const node = tr.doc.nodeAt(selectedImageNode.pos)
      if (node && node.type.name === 'image') {
        tr.setNodeMarkup(selectedImageNode.pos, undefined, {
          ...node.attrs,
          width
        })
      }
      return true
    })
    setSelectedImageNode(null)
  }

  const setLink = () => {
    if (!editor) return
    const prevUrl = editor.getAttributes('link').href || ''
    const url = window.prompt('Enter URL:', prevUrl)
    if (url === null) return
    if (url === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
    }
  }

  return (
    <div className={`relative flex flex-col w-full flex-1 h-full min-h-0 ${className}`}>
      {/* Always-visible formatting toolbar: no focus-triggered popups. */}
      <div className="sticky top-0 z-30 mb-3 shrink-0 rounded-[var(--card-radius)] border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-2 shadow-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().undo().run() }} title="Undo" icon={<Undo2 size={14} />} />
          <Button variant="outline" size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().redo().run() }} title="Redo" icon={<Redo2 size={14} />} />
          <span className="mx-1 h-5 w-px bg-[var(--color-border)]" />
          <Button variant={editor?.isActive('bold') ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleBold().run() }} title="Bold" icon={<Bold size={14} />} />
          <Button variant={editor?.isActive('italic') ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleItalic().run() }} title="Italic" icon={<Italic size={14} />} />
          <Button variant={editor?.isActive('underline') ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleUnderline().run() }} title="Underline" icon={<UnderlineIcon size={14} />} />
          <Button variant={editor?.isActive('highlight') ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleHighlight().run() }} title="Highlight" icon={<Highlighter size={14} />} />
          <span className="mx-1 h-5 w-px bg-[var(--color-border)]" />
          <Button variant={editor?.isActive('heading', { level: 1 }) ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleHeading({ level: 1 }).run() }} title="Heading 1" icon={<Heading1 size={14} />} />
          <Button variant={editor?.isActive('heading', { level: 2 }) ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleHeading({ level: 2 }).run() }} title="Heading 2" icon={<Heading2 size={14} />} />
          <Button variant={editor?.isActive('heading', { level: 3 }) ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleHeading({ level: 3 }).run() }} title="Heading 3" icon={<Heading3 size={14} />} />
          <Button variant={editor?.isActive('bulletList') ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleBulletList().run() }} title="Bullet list" icon={<List size={14} />} />
          <Button variant={editor?.isActive('taskList') ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleTaskList().run() }} title="Checklist" icon={<CheckSquare size={14} />} />
          <Button variant={editor?.isActive('blockquote') ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleBlockquote().run() }} title="Quote" icon={<Quote size={14} />} />
          <Button variant={editor?.isActive('codeBlock') ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().toggleCodeBlock().run() }} title="Code block" icon={<Code size={14} />} />
          <Button variant="outline" size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() }} title="Insert table" icon={<TableIcon size={14} />} />
          <Button variant={editor?.isActive('link') ? 'primary' : 'outline'} size="icon-sm" onMouseDown={e => { e.preventDefault(); setLink() }} title="Add or edit link" icon={<LinkIcon size={14} />} />
          {onImageUploadRequested && (
            <Button variant="outline" size="icon-sm" onMouseDown={e => { e.preventDefault(); onImageUploadRequested() }} title="Insert image" icon={<ImageIcon size={14} />} />
          )}
          <Button variant="outline" size="icon-sm" onMouseDown={e => { e.preventDefault(); editor?.chain().focus().unsetAllMarks().clearNodes().run() }} title="Clear formatting" icon={<Eraser size={14} />} />
        </div>
      </div>

      {/* ── Editor Canvas: Always Clickable & Editable taking full available area ── */}
      <div
        className="w-full flex-1 h-full min-h-[350px] cursor-text flex flex-col"
        onClick={() => {
          if (editor && !editor.isFocused) {
            editor.commands.focus()
          }
        }}
      >
        <EditorContent
          editor={editor}
          className="w-full flex-1 h-full bg-transparent text-[15px] sm:text-[16px] text-[var(--color-text-main)] placeholder-[var(--color-text-muted)] focus:outline-hidden leading-[1.75] resize-none font-sans border-0 p-0 outline-hidden contenteditable-editor"
          style={{ minHeight }}
        />
      </div>

      {/* ── Image Resize Floating Menu ── */}
      {selectedImageNode && (
        <div
          className="fixed z-50 bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-[var(--radius-md)] p-1 shadow-lg flex items-center gap-1 animate-fade-in"
          style={{
            top: `${selectedImageNode.element.getBoundingClientRect().top + window.scrollY - 40}px`,
            left: `${selectedImageNode.element.getBoundingClientRect().left + window.scrollX}px`,
          }}
        >
          {(['25%', '50%', '100%'] as const).map(size => (
            <button
              key={size}
              type="button"
              onClick={() => resizeSelectedImage(size)}
              className="px-2 py-0.5 text-[10px] font-bold rounded hover:bg-[var(--color-accent)] text-[var(--color-text-main)] cursor-pointer"
            >
              {size}
            </button>
          ))}
          <div className="w-px h-3 bg-[var(--color-border)] mx-1" />
          <button
            type="button"
            onClick={() => setSelectedImageNode(null)}
            className="p-1 text-rose-500 hover:bg-rose-500/10 rounded cursor-pointer"
          >
            <X size={11} />
          </button>
        </div>
      )}
    </div>
  )
}
