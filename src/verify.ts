import { io, type Socket } from 'socket.io-client'
import { safeError } from './config'
import { start } from './server'

type Json = Record<string, any>

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

async function api(base: string, path: string, options: { method?: string; token?: string; body?: unknown } = {}) {
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const data = (await response.json().catch(() => ({}))) as Json
  return { status: response.status, data }
}

function expectStatus(status: number, expected: number, data: unknown) {
  if (status !== expected) {
    throw new Error(`Expected ${expected}, got ${status}: ${JSON.stringify(data)}`)
  }
}

function connect(base: string, token: string) {
  const socket = io(base, { auth: { token } })
  return new Promise<Socket>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket connection timed out')), 15000)
    socket.on('connect', () => {
      clearTimeout(timer)
      resolve(socket)
    })
    socket.on('connect_error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

function once<T>(socket: Socket, event: string) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 15000)
    socket.once(event, (payload: T) => {
      clearTimeout(timer)
      resolve(payload)
    })
  })
}

function emitAck(socket: Socket, event: string, payload: unknown) {
  return new Promise<Json>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event} ack`)), 15000)
    socket.emit(event, payload, (result: Json) => {
      clearTimeout(timer)
      resolve(result)
    })
  })
}

async function run(base: string) {
  const health = await api(base, '/health')
  expectStatus(health.status, 200, health.data)

  const stamp = Date.now()
  const passwordA = 'password1'
  const userA = {
    email: `a.${stamp}@example.com`,
    username: `usera${stamp}`,
    password: passwordA,
    phone: '+1 555 0100',
  }
  const userB = { email: `b.${stamp}@example.com`, username: `userb${stamp}`, password: 'password2' }
  const userC = { email: `c.${stamp}@example.com`, username: `userc${stamp}`, password: 'password3' }
  const userD = { email: `d.${stamp}@example.com`, username: `userd${stamp}`, password: 'password4' }

  const short = await api(base, '/auth/register', { body: { ...userA, password: 'short' } })
  expectStatus(short.status, 400, short.data)

  const registeredA = await api(base, '/auth/register', { body: userA })
  expectStatus(registeredA.status, 201, registeredA.data)
  expect(registeredA.data.user.phone === '+1 555 0100', 'optional phone was not saved')

  const duplicate = await api(base, '/auth/register', { body: userA })
  expectStatus(duplicate.status, 409, duplicate.data)

  const registeredB = await api(base, '/auth/register', { body: userB })
  const registeredC = await api(base, '/auth/register', { body: userC })
  const registeredD = await api(base, '/auth/register', { body: userD })
  expectStatus(registeredB.status, 201, registeredB.data)
  expectStatus(registeredC.status, 201, registeredC.data)
  expectStatus(registeredD.status, 201, registeredD.data)

  const byEmail = await api(base, '/auth/login', { body: { identifier: userA.email.toUpperCase(), password: passwordA } })
  expectStatus(byEmail.status, 200, byEmail.data)
  const byUsername = await api(base, '/auth/login', {
    body: { identifier: userA.username.toUpperCase(), password: passwordA },
  })
  expectStatus(byUsername.status, 200, byUsername.data)
  const wrong = await api(base, '/auth/login', { body: { identifier: userA.email, password: 'not-the-password' } })
  expectStatus(wrong.status, 401, wrong.data)

  const tokenA = byEmail.data.token as string
  const tokenB = registeredB.data.token as string
  const tokenC = registeredC.data.token as string
  const tokenD = registeredD.data.token as string
  const idA = registeredA.data.user.id as string
  const idB = registeredB.data.user.id as string
  const idC = registeredC.data.user.id as string
  const idD = registeredD.data.user.id as string

  const me = await api(base, '/auth/me', { token: tokenA })
  expectStatus(me.status, 200, me.data)
  expect(me.data.user.username === userA.username, 'profile username mismatch')

  const self = await api(base, '/friends/request', { token: tokenA, body: { identifier: userA.username } })
  expectStatus(self.status, 400, self.data)
  const missing = await api(base, '/friends/request', { token: tokenA, body: { identifier: `nobody${stamp}` } })
  expectStatus(missing.status, 404, missing.data)

  const requestB = await api(base, '/friends/request', { token: tokenA, body: { identifier: userB.email } })
  expectStatus(requestB.status, 201, requestB.data)
  const duplicateRequest = await api(base, '/friends/request', { token: tokenA, body: { identifier: userB.username } })
  expectStatus(duplicateRequest.status, 409, duplicateRequest.data)

  const socketA = await connect(base, tokenA)
  const socketB = await connect(base, tokenB)
  const blocked = await emitAck(socketA, 'message:send', { recipientId: idB, text: 'too early' })
  expect(blocked.error === 'You can only message friends', `message before friendship was allowed: ${blocked.error}`)
  const historyBlocked = await api(base, `/messages/${idB}`, { token: tokenA })
  expectStatus(historyBlocked.status, 403, historyBlocked.data)

  const incoming = await api(base, '/friends/requests', { token: tokenB })
  expectStatus(incoming.status, 200, incoming.data)
  expect(incoming.data.incoming.length === 1, 'recipient did not see the friend request')
  const friendshipId = incoming.data.incoming[0].id as string
  const accepted = await api(base, `/friends/${friendshipId}/accept`, { method: 'POST', token: tokenB })
  expectStatus(accepted.status, 200, accepted.data)
  const again = await api(base, '/friends/request', { token: tokenA, body: { identifier: userB.username } })
  expectStatus(again.status, 409, again.data)

  const live = once<Json>(socketB, 'message:new')
  const sent = await emitAck(socketA, 'message:send', { recipientId: idB, text: 'hello' })
  expect(sent.message?.text === 'hello', 'send ack did not return the message')
  const delivered = await live
  expect(delivered.id === sent.message.id, 'live message did not match the saved message')

  expect(sent.message.deliveredAt, 'an online friend did not receive a delivery receipt')
  const readNotice = once<Json>(socketA, 'message:read')
  const history = await api(base, `/messages/${idA}`, { token: tokenB })
  expectStatus(history.status, 200, history.data)
  expect(history.data.messages.length === 1, 'history did not include the message')
  expect(history.data.messages[0].readAt, 'opening the thread did not mark the message read')
  const seen = await readNotice
  expect(Array.isArray(seen.ids) && seen.ids.includes(sent.message.id), 'the sender was not told the message was seen')

  const typing = once<Json>(socketB, 'typing')
  socketA.emit('typing', { to: idB, active: true })
  const typingEvent = await typing
  expect(typingEvent.from === idA && typingEvent.active === true, 'typing status was not relayed')

  const note = new File([Buffer.from('hello-file')], 'notes.txt', { type: 'text/plain' })
  const form = new FormData()
  form.append('recipientId', idB)
  form.append('file', note)
  const uploaded = await fetch(`${base}/media`, { method: 'POST', headers: { Authorization: `Bearer ${tokenA}` }, body: form })
  const uploadedBody = (await uploaded.json()) as Json
  expectStatus(uploaded.status, 201, uploadedBody)
  expect(uploadedBody.message.attachment.kind === 'file', 'a text file was not stored as a file')
  const downloaded = await fetch(`${base}/media/${uploadedBody.message.attachment.fileId}`, {
    headers: { Authorization: `Bearer ${tokenB}` },
  })
  expect(downloaded.status === 200 && (await downloaded.text()) === 'hello-file', 'the friend could not download the file')

  const stranger = new FormData()
  stranger.append('recipientId', idC)
  stranger.append('file', new File([Buffer.from('nope')], 'nope.txt', { type: 'text/plain' }))
  const blockedFile = await fetch(`${base}/media`, { method: 'POST', headers: { Authorization: `Bearer ${tokenA}` }, body: stranger })
  expect(blockedFile.status === 403, 'a file was sent to someone who is not a friend')

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const photoForm = new FormData()
  photoForm.append('recipientId', idB)
  photoForm.append('file', new File([png], 'dot.png', { type: 'image/png' }))
  const photo = await fetch(`${base}/media`, { method: 'POST', headers: { Authorization: `Bearer ${tokenA}` }, body: photoForm })
  const photoBody = (await photo.json()) as Json
  expectStatus(photo.status, 201, photoBody)
  expect(photoBody.message.attachment.kind === 'image', 'a photo was not stored as an image')

  const friends = await api(base, '/friends', { token: tokenA })
  expectStatus(friends.status, 200, friends.data)
  expect(friends.data.friends[0].user.id === idB, 'friend list did not include the accepted friend')
  expect(friends.data.friends[0].lastMessage.text === 'Photo', 'friend list did not preview the latest photo')
  expect(friends.data.friends[0].unread === 0, 'outgoing photos were counted as unread')

  const requestC = await api(base, '/friends/request', { token: tokenA, body: { identifier: userC.username } })
  expectStatus(requestC.status, 201, requestC.data)
  const declined = await api(base, `/friends/${requestC.data.request.id}/decline`, { method: 'POST', token: tokenC })
  expectStatus(declined.status, 200, declined.data)
  const requestsAfterDecline = await api(base, '/friends/requests', { token: tokenC })
  expect(requestsAfterDecline.data.incoming.length === 0, 'declined request was still incoming')
  const requestCAgain = await api(base, '/friends/request', { token: tokenA, body: { identifier: userC.email } })
  expectStatus(requestCAgain.status, 201, requestCAgain.data)

  const callId = `call-${stamp}`
  const invited = once<Json>(socketB, 'call:invite')
  socketA.emit('call:invite', { to: idB, callId, type: 'video' })
  const invite = await invited
  expect(invite.callId === callId && invite.type === 'video' && invite.from.id === idA, 'video invite was not relayed')

  const acceptedCall = once<Json>(socketA, 'call:accept')
  socketB.emit('call:accept', { to: idA, callId })
  expect((await acceptedCall).from === idB, 'call accept was not relayed')

  const offered = once<Json>(socketB, 'call:offer')
  socketA.emit('call:offer', { to: idB, callId, sdp: { type: 'offer', sdp: 'offer-sdp' } })
  expect((await offered).sdp.sdp === 'offer-sdp', 'offer was not relayed')

  const answered = once<Json>(socketA, 'call:answer')
  socketB.emit('call:answer', { to: idA, callId, sdp: { type: 'answer', sdp: 'answer-sdp' } })
  expect((await answered).sdp.sdp === 'answer-sdp', 'answer was not relayed')

  const iced = once<Json>(socketB, 'call:ice')
  socketA.emit('call:ice', { to: idB, callId, candidate: { candidate: 'candidate-1' } })
  expect((await iced).candidate.candidate === 'candidate-1', 'ice candidate was not relayed')

  const voiceId = `voice-${stamp}`
  const voiceInvited = once<Json>(socketB, 'call:invite')
  socketA.emit('call:invite', { to: idB, callId: voiceId, type: 'audio' })
  const voiceInvite = await voiceInvited
  expect(voiceInvite.type === 'audio', 'voice invite was not relayed')
  const ended = once<Json>(socketB, 'call:end')
  socketA.emit('call:end', { to: idB, callId: voiceId })
  expect((await ended).callId === voiceId, 'call end was not relayed')

  const rejected = once<Json>(socketA, 'call:error')
  socketA.emit('call:invite', { to: idC, callId: `stranger-${stamp}`, type: 'audio' })
  expect((await rejected).error === 'Not friends', 'a non-friend call was allowed')

  const requestD = await api(base, '/friends/request', { token: tokenA, body: { identifier: userD.username } })
  expectStatus(requestD.status, 201, requestD.data)
  const dRequests = await api(base, '/friends/requests', { token: tokenD })
  const acceptD = await api(base, `/friends/${dRequests.data.incoming[0].id}/accept`, { method: 'POST', token: tokenD })
  expectStatus(acceptD.status, 200, acceptD.data)
  const unavailable = once<Json>(socketA, 'call:unavailable')
  socketA.emit('call:invite', { to: idD, callId: `offline-${stamp}`, type: 'audio' })
  expect((await unavailable).callId === `offline-${stamp}`, 'offline friend did not return unavailable')

  socketB.disconnect()
  await new Promise((resolve) => setTimeout(resolve, 300))
  const cameBack = once<Json>(socketA, 'presence')
  const socketB2 = await connect(base, tokenB)
  const presence = await cameBack
  expect(presence.userId === idB && presence.online === true, 'a friend coming online was not announced')
  socketA.disconnect()
  socketB2.disconnect()
}

async function main() {
  const running = await start(0, 'chat_test')
  try {
    await run(running.url)
    console.log('All server checks passed')
  } finally {
    await running.stop({ drop: true })
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    if (err instanceof Error && err.stack) console.error(err.stack.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, 'mongodb://***'))
    else console.error(safeError(err))
    process.exit(1)
  })
