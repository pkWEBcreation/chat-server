import { Router } from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { getConfig } from '../config'
import { User } from '../models/User'
import { asyncRoute } from '../middleware/asyncRoute'
import { requireAuth, requireUserId } from '../middleware/auth'
import { publicUser } from '../services/users'

const router = Router()

const registerSchema = z.object({
  email: z.string().trim().email('Enter a valid email').max(200),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be 3–20 letters, numbers, or underscores')
    .max(20, 'Username must be 3–20 letters, numbers, or underscores')
    .regex(/^[a-zA-Z0-9_]+$/, 'Username must be 3–20 letters, numbers, or underscores'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(100),
  phone: z.preprocess(
    (value) => (value == null ? undefined : value),
    z
      .string()
      .trim()
      .max(20, 'Enter a valid phone number')
      .regex(/^[0-9+().\-\s]*$/, 'Enter a valid phone number')
      .optional(),
  ),
})

const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Enter an email or username'),
  password: z.string().min(1, 'Enter your password'),
})

function signToken(userId: string) {
  return jwt.sign({ sub: userId }, getConfig().jwtSecret, { expiresIn: '30d' })
}

router.post(
  '/register',
  asyncRoute(async (req, res) => {
    const parsed = registerSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' })
      return
    }
    const email = parsed.data.email.toLowerCase()
    const username = parsed.data.username.toLowerCase()
    const phone = parsed.data.phone?.trim() ? parsed.data.phone.trim() : null
    const passwordHash = await bcrypt.hash(parsed.data.password, 10)
    try {
      const user = await User.create({ email, username, passwordHash, phone })
      res.status(201).json({ token: signToken(String(user._id)), user: publicUser(user) })
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 11000) {
        const field = Object.keys((err as { keyPattern?: Record<string, unknown> }).keyPattern ?? {})[0]
        res.status(409).json({
          error: field === 'username' ? 'Username is already in use' : 'Email is already in use',
        })
        return
      }
      throw err
    }
  }),
)

router.post(
  '/login',
  asyncRoute(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' })
      return
    }
    const identifier = parsed.data.identifier.trim().toLowerCase()
    const query = identifier.includes('@') ? { email: identifier } : { username: identifier }
    const user = await User.findOne(query).select('+passwordHash')
    const matches = user ? await bcrypt.compare(parsed.data.password, user.passwordHash) : false
    if (!user || !matches) {
      res.status(401).json({ error: 'Invalid email, username, or password' })
      return
    }
    res.json({ token: signToken(String(user._id)), user: publicUser(user) })
  }),
)

router.get(
  '/me',
  requireAuth,
  asyncRoute(async (req, res) => {
    const me = requireUserId(req, res)
    if (!me) return
    const user = await User.findById(me)
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' })
      return
    }
    res.json({ user: publicUser(user) })
  }),
)

export default router
