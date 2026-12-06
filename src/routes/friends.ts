import { Router } from 'express'
import { z } from 'zod'
import { asyncRoute } from '../middleware/asyncRoute'
import { requireAuth, requireUserId } from '../middleware/auth'
import { acceptFriend, declineFriend, listFriends, listRequests, requestFriend } from '../services/friends'
import { announcePresence } from '../socket'

const router = Router()
router.use(requireAuth)

const requestSchema = z.object({
  identifier: z.string().trim().min(1, 'Enter an email or username'),
})

router.post(
  '/request',
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    const parsed = requestSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' })
      return
    }
    const result = await requestFriend(me, parsed.data.identifier)
    if ('error' in result) {
      res.status(result.status).json({ error: result.error })
      return
    }
    res.status(result.status).json({ request: result.request })
  }),
)

router.get(
  '/requests',
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    res.json(await listRequests(me))
  }),
)

router.get(
  '/',
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    res.json({ friends: await listFriends(me) })
  }),
)

router.post(
  '/:id/accept',
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    const result = await acceptFriend(me, String(req.params.id))
    if ('error' in result) {
      res.status(result.status).json({ error: result.error })
      return
    }
    announcePresence(result.users[0], result.users[1])
    res.json({ ok: true })
  }),
)

router.post(
  '/:id/decline',
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    const result = await declineFriend(me, String(req.params.id))
    if ('error' in result) {
      res.status(result.status).json({ error: result.error })
      return
    }
    res.json(result)
  }),
)

export default router
