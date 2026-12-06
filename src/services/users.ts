import { User } from '../models/User'

export type PublicUser = {
  id: string
  email: string
  username: string
  phone: string | null
}

export function publicUser(user: {
  _id: unknown
  email: string
  username: string
  phone?: string | null
}): PublicUser {
  return {
    id: String(user._id),
    email: user.email,
    username: user.username,
    phone: user.phone ?? null,
  }
}

export async function findUserByIdentifier(identifier: string) {
  const value = identifier.trim().toLowerCase()
  if (!value) return null
  if (value.includes('@')) return User.findOne({ email: value })
  return User.findOne({ username: value })
}
