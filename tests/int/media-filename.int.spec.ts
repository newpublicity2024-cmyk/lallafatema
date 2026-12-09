import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

import { keepClientUploadFilename } from '@/collections/Media'

/**
 * A client upload's stored filename must be the name its blob was written under.
 *
 * Reproduces the live defect from media #3288 (2026-12-04): Payload sanitises the incoming name
 * AFTER the browser has already written the blob, `sanitize-filename` caps the base at 255 UTF-8
 * bytes, and the document ends up pointing at a file that does not exist.
 */

// The real names, from production storage and the production row.
const BLOB_NAME =
  '- تعود القفازات الجلدية إلى صيحات الموضة الشتوية، تعرفي على أجمل ألوانها وطرق تنسيقها مع المعاطف والإطلالات اليومية. المقال الثالث-cKhkVBC0XpoJFL6iWwWkUio3IwHAbv.jpg'
const STORED_NAME =
  '- تعود القفازات الجلدية إلى صيحات الموضة الشتوية، تعرفي على أجمل ألوانها وطرق تنسيقها مع المعاطف والإطلالات اليومية. المقال الثالث-cKhkVBC0XpoJFL6.jpg'

/** Payload's own sanitiser, resolved the way Payload resolves it (it is not our dependency). */
function payloadSanitized(name: string): string {
  const fromPayload = createRequire(createRequire(import.meta.url).resolve('payload'))
  const sanitize = fromPayload('sanitize-filename') as (s: string) => string
  const dot = name.lastIndexOf('.')
  return sanitize(name.substring(0, dot)) + name.slice(dot)
}

type HookArgs = Parameters<typeof keepClientUploadFilename>[0]
const run = (args: { operation: 'create' | 'update'; file?: unknown; filename?: unknown }) =>
  keepClientUploadFilename({
    data: { filename: args.filename, alt: 'x' },
    operation: args.operation,
    req: { file: args.file },
  } as unknown as HookArgs)

describe('the defect this guards against', () => {
  it("Payload's sanitiser turns the real blob name into the stored, broken one", () => {
    expect(Buffer.byteLength(BLOB_NAME)).toBeGreaterThan(255)
    expect(payloadSanitized(BLOB_NAME)).toBe(STORED_NAME)
    expect(payloadSanitized(BLOB_NAME)).not.toBe(BLOB_NAME)
  })

  it('leaves names under the byte cap alone, so ordinary uploads were never affected', () => {
    const short = 'صورة-قصيرة-dzWgEnvWwq0soaO5PmuSMUOh6FPdi0.jpg'
    expect(payloadSanitized(short)).toBe(short)
  })
})

describe('keepClientUploadFilename', () => {
  const clientFile = { name: BLOB_NAME, clientUploadContext: { url: 'https://store/x' }, data: Buffer.alloc(1) }

  it('restores the blob name on a client-upload create the sanitiser shortened', () => {
    const out = run({ operation: 'create', file: clientFile, filename: STORED_NAME })
    expect(out.filename).toBe(BLOB_NAME)
    expect(out.alt).toBe('x')
  })

  it('leaves a server upload alone (its file is written under the sanitised name)', () => {
    const serverFile = { name: BLOB_NAME, data: Buffer.alloc(1), mimetype: 'image/jpeg' }
    expect(run({ operation: 'create', file: serverFile, filename: STORED_NAME }).filename).toBe(STORED_NAME)
  })

  it('leaves updates alone', () => {
    expect(run({ operation: 'update', file: clientFile, filename: STORED_NAME }).filename).toBe(STORED_NAME)
  })

  it('changes nothing when the names already agree, or when there is no file', () => {
    expect(run({ operation: 'create', file: clientFile, filename: BLOB_NAME }).filename).toBe(BLOB_NAME)
    expect(run({ operation: 'create', file: undefined, filename: STORED_NAME }).filename).toBe(STORED_NAME)
  })

  it('never accepts a name that is not a single path segment, or not a string', () => {
    const nested = { ...clientFile, name: 'folder/' + BLOB_NAME }
    expect(run({ operation: 'create', file: nested, filename: STORED_NAME }).filename).toBe(STORED_NAME)
    const empty = { ...clientFile, name: '' }
    expect(run({ operation: 'create', file: empty, filename: STORED_NAME }).filename).toBe(STORED_NAME)
    const numeric = { ...clientFile, name: 42 }
    expect(run({ operation: 'create', file: numeric, filename: STORED_NAME }).filename).toBe(STORED_NAME)
  })
})
