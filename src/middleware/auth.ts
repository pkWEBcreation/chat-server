import type { NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { getConfig } from '../config'

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.header('authorization')
  if (!header?.toLowerCase().startsWith('bearer ')) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }
  try {
    const decoded = jwt.verify(header.slice(7).trim(), getConfig().jwtSecret)
    if (typeof decoded === 'string' || typeof decoded.sub !== 'string' || !decoded.sub) {
      res.status(401).json({ error: 'Unauthorized' })
      return
    }
    req.userId = decoded.sub
    next()
  } catch {
    res.status(401).json({ error: 'Unauthorized' })
  }
}

export function requireUserId(req: Request, res: Response) {
  if (!req.userId) {
    res.status(401).json({ error: 'Unauthorized' })
    return null
  }
  return req.userId
}
