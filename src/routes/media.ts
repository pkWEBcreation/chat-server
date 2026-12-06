import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { Router } from 'express'
import multer from 'multer'
import { asyncRoute } from '../middleware/asyncRoute'
import { requireAuth, requireUserId } from '../middleware/auth'
import { Message } from '../models/Message'
import { createDirectMessage, type AttachmentDto } from '../services/messages'
import { getIo, publishMessage } from '../socket'

const uploadDir = process.env.VERCEL ? path.join('/tmp', 'chat-uploads') : path.resolve(__dirname, '../uploads')
fs.mkdirSync(uploadDir, { recursive: true })

function safeExt(name: string) {
  const ext = path.extname(name).toLowerCase()
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : ''
}

function kindFromMime(mime: string): AttachmentDto['kind'] {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return 'file'
}

function cleanName(name: string) {
  const base = path.basename(name).replace(/[\r\n"]/g, '').trim()
  return (base || 'file').slice(0, 120)
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, uploadDir),
    filename: (_req, file, callback) => callback(null, `${crypto.randomUUID()}${safeExt(file.originalname)}`),
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
})

const router = Router()
router.use(requireAuth)

router.post(
  '/',
  (req, res, next) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (!err) {
        next()
        return
      }
      const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : ''
      res.status(400).json({ error: code === 'LIMIT_FILE_SIZE' ? 'Files must be 25 MB or smaller' : 'Could not read that file' })
    })
  },
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    const file = req.file
    const recipientId = typeof req.body?.recipientId === 'string' ? req.body.recipientId : ''
    if (!file) {
      res.status(400).json({ error: 'Choose a file' })
      return
    }
    const remove = () => fs.promises.unlink(file.path).catch(() => undefined)
    if (!file.size) {
      await remove()
      res.status(400).json({ error: 'That file is empty' })
      return
    }
    const mime = (file.mimetype || 'application/octet-stream').slice(0, 120)
    const attachment: AttachmentDto = {
      fileId: file.filename,
      name: cleanName(file.originalname),
      mime,
      size: file.size,
      kind: kindFromMime(mime),
    }
    const created = await createDirectMessage(me, recipientId, '', attachment)
    if ('error' in created) {
      await remove()
      res.status(created.error === 'You can only message friends' ? 403 : 400).json({ error: created.error })
      return
    }
    const io = getIo()
    const message = io ? await publishMessage(io, created.message) : created.message
    res.status(201).json({ message })
  }),
)

router.get(
  '/:fileId',
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    const fileId = String(req.params.fileId)
    if (!/^[a-zA-Z0-9.-]+$/.test(fileId)) {
      res.status(404).json({ error: 'File not found' })
      return
    }
    const message = await Message.findOne({ 'attachment.fileId': fileId })
    if (!message?.attachment) {
      res.status(404).json({ error: 'File not found' })
      return
    }
    if (String(message.sender) !== me && String(message.recipient) !== me) {
      res.status(403).json({ error: 'File not found' })
      return
    }
    const stored = path.resolve(uploadDir, fileId)
    if (path.dirname(stored) !== path.resolve(uploadDir) || !fs.existsSync(stored)) {
      res.status(404).json({ error: 'File not found' })
      return
    }
    const mime = message.attachment.mime.replace(/[^\w.+/-]/g, '') || 'application/octet-stream'
    const inline =
      (message.attachment.kind === 'image' && mime !== 'image/svg+xml') ||
      message.attachment.kind === 'video' ||
      message.attachment.kind === 'audio'
    const name = cleanName(message.attachment.name)
    res.setHeader('Content-Type', mime)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name}"`)
    res.sendFile(stored)
  }),
)

export default router
