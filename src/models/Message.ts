import mongoose, { Schema } from 'mongoose'

const attachmentSchema = new Schema(
  {
    fileId: { type: String, required: true },
    name: { type: String, required: true },
    mime: { type: String, required: true },
    size: { type: Number, required: true },
    kind: { type: String, enum: ['image', 'video', 'audio', 'file'], required: true },
  },
  { _id: false },
)

const messageSchema = new Schema(
  {
    sender: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    recipient: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    text: { type: String, default: '', maxlength: 4000 },
    attachment: { type: attachmentSchema, default: null },
    deliveredAt: { type: Date, default: null },
    readAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
)

messageSchema.index({ sender: 1, recipient: 1, createdAt: -1 })
messageSchema.index({ 'attachment.fileId': 1 })

export const Message = mongoose.model('Message', messageSchema)
