import { Router } from 'express'
import { asyncRoute } from '../middleware/asyncRoute'
import { requireAuth, requireUserId } from '../middleware/auth'
import { listMessages, markThreadRead } from '../services/messages'
import { notifyRead } from '../socket'

const router = Router()
router.use(requireAuth)

router.get(
  '/:friendId',
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    const before = typeof req.query.before === 'string' ? req.query.before : undefined
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50
    const safeLimit = Number.isFinite(limit) ? limit : 50
    const result = await listMessages(me, String(req.params.friendId), before, safeLimit)
    if ('messages' in result) {
      if (result.readIds.length) notifyRead(result.senderId, result.readIds, result.readAt, me)
      res.json({ messages: result.messages })
      return
    }
    res.status(result.status).json({ error: result.error })
  }),
)

router.post(
  '/:friendId/read',
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    const result = await markThreadRead(me, String(req.params.friendId))
    if ('error' in result) {
      res.status(result.status).json({ error: result.error })
      return
    }
    if (result.readIds.length) notifyRead(result.senderId, result.readIds, result.readAt, me)
    res.json({ ok: true })
  }),
)

export default router
