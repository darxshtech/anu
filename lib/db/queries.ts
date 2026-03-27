import "server-only";

import { type Collection, MongoClient } from "mongodb";
import type { ArtifactKind } from "@/components/chat/artifact";
import type { VisibilityType } from "@/components/chat/visibility-selector";
import { ChatbotError } from "../errors";
import { generateUUID } from "../utils";
import type {
  Chat,
  DBMessage,
  Document,
  Stream,
  Suggestion,
  User,
  Vote,
} from "./schema";
import { generateHashedPassword } from "./utils";

type Collections = {
  users: Collection<User>;
  chats: Collection<Chat>;
  messages: Collection<DBMessage>;
  votes: Collection<Vote>;
  documents: Collection<Document>;
  suggestions: Collection<Suggestion>;
  streams: Collection<Stream>;
};

const globalForMongo = globalThis as typeof globalThis & {
  mongoClientPromise?: Promise<MongoClient>;
  mongoIndexesReady?: boolean;
};

function getMongoClientPromise() {
  const uri = process.env.MONGODB_URI;
  if (
    !uri ||
    uri.trim() === "" ||
    uri.includes("your_mongodb_connection_string_here")
  ) {
    throw new ChatbotError(
      "bad_request:database",
      "Set MONGODB_URI in .env.local to a valid MongoDB connection string"
    );
  }

  if (!globalForMongo.mongoClientPromise) {
    const client = new MongoClient(uri);
    globalForMongo.mongoClientPromise = client.connect();
  }

  return globalForMongo.mongoClientPromise;
}

async function getCollections(): Promise<Collections> {
  const client = await getMongoClientPromise();
  const db = client.db(process.env.MONGODB_DB ?? "chatbot");

  const collections: Collections = {
    users: db.collection<User>("User"),
    chats: db.collection<Chat>("Chat"),
    messages: db.collection<DBMessage>("Message_v2"),
    votes: db.collection<Vote>("Vote_v2"),
    documents: db.collection<Document>("Document"),
    suggestions: db.collection<Suggestion>("Suggestion"),
    streams: db.collection<Stream>("Stream"),
  };

  if (!globalForMongo.mongoIndexesReady) {
    await Promise.allSettled([
      collections.users.createIndex({ email: 1 }),
      collections.chats.createIndex({ userId: 1, createdAt: -1 }),
      collections.messages.createIndex({ chatId: 1, createdAt: 1 }),
      collections.votes.createIndex(
        { chatId: 1, messageId: 1 },
        { unique: true }
      ),
      collections.documents.createIndex({ id: 1, createdAt: -1 }),
      collections.suggestions.createIndex({ documentId: 1 }),
      collections.streams.createIndex({ chatId: 1, createdAt: 1 }),
    ]);
    globalForMongo.mongoIndexesReady = true;
  }

  return collections;
}

export async function getUser(email: string): Promise<User[]> {
  try {
    const { users } = await getCollections();
    return await users.find({ email }).toArray();
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get user by email"
    );
  }
}

export async function createUser(email: string, password: string) {
  const hashedPassword = generateHashedPassword(password);

  try {
    const { users } = await getCollections();
    const now = new Date();
    const newUser: User = {
      id: generateUUID(),
      email,
      password: hashedPassword,
      emailVerified: false,
      isAnonymous: false,
      createdAt: now,
      updatedAt: now,
    };
    await users.insertOne(newUser);
    return newUser;
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError("bad_request:database", "Failed to create user");
  }
}

export async function createGuestUser() {
  const email = `guest-${Date.now()}`;
  const password = generateHashedPassword(generateUUID());

  try {
    const { users } = await getCollections();
    const now = new Date();
    const newUser: User = {
      id: generateUUID(),
      email,
      password,
      emailVerified: false,
      isAnonymous: true,
      createdAt: now,
      updatedAt: now,
    };
    await users.insertOne(newUser);
    return [{ id: newUser.id, email: newUser.email }];
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to create guest user"
    );
  }
}

export async function saveChat({
  id,
  userId,
  title,
  visibility,
}: {
  id: string;
  userId: string;
  title: string;
  visibility: VisibilityType;
}) {
  try {
    const { chats } = await getCollections();
    const newChat: Chat = {
      id,
      createdAt: new Date(),
      userId,
      title,
      visibility,
    };
    await chats.insertOne(newChat);
    return newChat;
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError("bad_request:database", "Failed to save chat");
  }
}

export async function deleteChatById({ id }: { id: string }) {
  try {
    const { chats, votes, messages, streams } = await getCollections();
    const chatToDelete = await chats.findOne({ id });

    await Promise.all([
      votes.deleteMany({ chatId: id }),
      messages.deleteMany({ chatId: id }),
      streams.deleteMany({ chatId: id }),
    ]);

    await chats.deleteOne({ id });
    return chatToDelete ?? null;
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to delete chat by id"
    );
  }
}

export async function deleteAllChatsByUserId({ userId }: { userId: string }) {
  try {
    const { chats, votes, messages, streams } = await getCollections();
    const userChats = await chats
      .find({ userId }, { projection: { id: 1 } })
      .toArray();

    if (userChats.length === 0) {
      return { deletedCount: 0 };
    }

    const chatIds = userChats
      .map((c) => c.id)
      .filter((id): id is string => Boolean(id));

    await Promise.all([
      votes.deleteMany({ chatId: { $in: chatIds } }),
      messages.deleteMany({ chatId: { $in: chatIds } }),
      streams.deleteMany({ chatId: { $in: chatIds } }),
    ]);

    const { deletedCount } = await chats.deleteMany({ userId });
    return { deletedCount: deletedCount ?? 0 };
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to delete all chats by user id"
    );
  }
}

export async function getChatsByUserId({
  id,
  limit,
  startingAfter,
  endingBefore,
}: {
  id: string;
  limit: number;
  startingAfter: string | null;
  endingBefore: string | null;
}) {
  try {
    const extendedLimit = limit + 1;
    const { chats } = await getCollections();

    const baseQuery: Record<string, unknown> = { userId: id };

    if (startingAfter) {
      const selectedChat = await chats.findOne({ id: startingAfter });
      if (!selectedChat) {
        throw new ChatbotError(
          "not_found:database",
          `Chat with id ${startingAfter} not found`
        );
      }
      baseQuery.createdAt = { $gt: selectedChat.createdAt };
    } else if (endingBefore) {
      const selectedChat = await chats.findOne({ id: endingBefore });
      if (!selectedChat) {
        throw new ChatbotError(
          "not_found:database",
          `Chat with id ${endingBefore} not found`
        );
      }
      baseQuery.createdAt = { $lt: selectedChat.createdAt };
    }

    const filteredChats = await chats
      .find(baseQuery)
      .sort({ createdAt: -1 })
      .limit(extendedLimit)
      .toArray();

    const hasMore = filteredChats.length > limit;

    return {
      chats: hasMore ? filteredChats.slice(0, limit) : filteredChats,
      hasMore,
    };
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get chats by user id"
    );
  }
}

export async function getChatById({ id }: { id: string }) {
  try {
    const { chats } = await getCollections();
    return await chats.findOne({ id });
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError("bad_request:database", "Failed to get chat by id");
  }
}

export async function saveMessages({ messages }: { messages: DBMessage[] }) {
  try {
    const { messages: messageCollection } = await getCollections();
    if (messages.length === 0) {
      return;
    }
    await messageCollection.insertMany(messages);
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError("bad_request:database", "Failed to save messages");
  }
}

export async function updateMessage({
  id,
  parts,
}: {
  id: string;
  parts: DBMessage["parts"];
}) {
  try {
    const { messages } = await getCollections();
    await messages.updateOne({ id }, { $set: { parts } });
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError("bad_request:database", "Failed to update message");
  }
}

export async function getMessagesByChatId({ id }: { id: string }) {
  try {
    const { messages } = await getCollections();
    return await messages.find({ chatId: id }).sort({ createdAt: 1 }).toArray();
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get messages by chat id"
    );
  }
}

export async function voteMessage({
  chatId,
  messageId,
  type,
}: {
  chatId: string;
  messageId: string;
  type: "up" | "down";
}) {
  try {
    const { votes } = await getCollections();
    const existingVote = await votes.findOne({ messageId });

    if (existingVote) {
      await votes.updateOne(
        { chatId, messageId },
        { $set: { isUpvoted: type === "up" } },
        { upsert: true }
      );
      return;
    }

    await votes.insertOne({
      chatId,
      messageId,
      isUpvoted: type === "up",
    });
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError("bad_request:database", "Failed to vote message");
  }
}

export async function getVotesByChatId({ id }: { id: string }) {
  try {
    const { votes } = await getCollections();
    return await votes.find({ chatId: id }).toArray();
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get votes by chat id"
    );
  }
}

export async function saveDocument({
  id,
  title,
  kind,
  content,
  userId,
}: {
  id: string;
  title: string;
  kind: ArtifactKind;
  content: string;
  userId: string;
}) {
  try {
    const { documents } = await getCollections();
    const newDocument: Document = {
      id,
      createdAt: new Date(),
      title,
      content,
      kind,
      userId,
    };
    await documents.insertOne(newDocument);
    return [newDocument];
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError("bad_request:database", "Failed to save document");
  }
}

export async function updateDocumentContent({
  id,
  content,
}: {
  id: string;
  content: string;
}) {
  try {
    const { documents } = await getCollections();
    const latest = await documents
      .find({ id })
      .sort({ createdAt: -1 })
      .limit(1)
      .next();

    if (!latest) {
      throw new ChatbotError("not_found:database", "Document not found");
    }

    await documents.updateOne(
      { id: latest.id, createdAt: latest.createdAt },
      { $set: { content } }
    );

    return [{ ...latest, content }];
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to update document content"
    );
  }
}

export async function getDocumentsById({ id }: { id: string }) {
  try {
    const { documents } = await getCollections();
    return await documents.find({ id }).sort({ createdAt: 1 }).toArray();
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get documents by id"
    );
  }
}

export async function getDocumentById({ id }: { id: string }) {
  try {
    const { documents } = await getCollections();
    return await documents.find({ id }).sort({ createdAt: -1 }).limit(1).next();
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get document by id"
    );
  }
}

export async function deleteDocumentsByIdAfterTimestamp({
  id,
  timestamp,
}: {
  id: string;
  timestamp: Date;
}) {
  try {
    const { suggestions, documents } = await getCollections();
    await suggestions.deleteMany({
      documentId: id,
      documentCreatedAt: { $gt: timestamp },
    });

    const docsToDelete = await documents
      .find({ id, createdAt: { $gt: timestamp } })
      .toArray();
    await documents.deleteMany({ id, createdAt: { $gt: timestamp } });
    return docsToDelete;
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to delete documents by id after timestamp"
    );
  }
}

export async function saveSuggestions({
  suggestions,
}: {
  suggestions: Suggestion[];
}) {
  try {
    const { suggestions: suggestionCollection } = await getCollections();
    if (suggestions.length === 0) {
      return;
    }
    await suggestionCollection.insertMany(suggestions);
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to save suggestions"
    );
  }
}

export async function getSuggestionsByDocumentId({
  documentId,
}: {
  documentId: string;
}) {
  try {
    const { suggestions } = await getCollections();
    return await suggestions.find({ documentId }).toArray();
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get suggestions by document id"
    );
  }
}

export async function getMessageById({ id }: { id: string }) {
  try {
    const { messages } = await getCollections();
    const found = await messages.findOne({ id });
    return found ? [found] : [];
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get message by id"
    );
  }
}

export async function deleteMessagesByChatIdAfterTimestamp({
  chatId,
  timestamp,
}: {
  chatId: string;
  timestamp: Date;
}) {
  try {
    const { messages, votes } = await getCollections();
    const messagesToDelete = await messages
      .find(
        { chatId, createdAt: { $gte: timestamp } },
        { projection: { id: 1 } }
      )
      .toArray();

    const messageIds = messagesToDelete
      .map((m) => m.id)
      .filter((id): id is string => Boolean(id));

    if (messageIds.length === 0) {
      return;
    }

    await votes.deleteMany({ chatId, messageId: { $in: messageIds } });
    await messages.deleteMany({ chatId, id: { $in: messageIds } });
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to delete messages by chat id after timestamp"
    );
  }
}

export async function updateChatVisibilityById({
  chatId,
  visibility,
}: {
  chatId: string;
  visibility: "private" | "public";
}) {
  try {
    const { chats } = await getCollections();
    await chats.updateOne({ id: chatId }, { $set: { visibility } });
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to update chat visibility by id"
    );
  }
}

export async function updateChatTitleById({
  chatId,
  title,
}: {
  chatId: string;
  title: string;
}) {
  try {
    const { chats } = await getCollections();
    await chats.updateOne({ id: chatId }, { $set: { title } });
  } catch (_error) {
    return;
  }
}

export async function getMessageCountByUserId({
  id,
  differenceInHours,
}: {
  id: string;
  differenceInHours: number;
}) {
  try {
    const cutoffTime = new Date(
      Date.now() - differenceInHours * 60 * 60 * 1000
    );
    const { chats, messages } = await getCollections();
    const chatIds = await chats
      .find({ userId: id }, { projection: { id: 1 } })
      .toArray();
    const ids = chatIds
      .map((c) => c.id)
      .filter((cid): cid is string => Boolean(cid));
    if (ids.length === 0) {
      return 0;
    }
    return await messages.countDocuments({
      chatId: { $in: ids },
      createdAt: { $gte: cutoffTime },
      role: "user",
    });
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get message count by user id"
    );
  }
}

export async function createStreamId({
  streamId,
  chatId,
}: {
  streamId: string;
  chatId: string;
}) {
  try {
    const { streams } = await getCollections();
    await streams.insertOne({ id: streamId, chatId, createdAt: new Date() });
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to create stream id"
    );
  }
}

export async function getStreamIdsByChatId({ chatId }: { chatId: string }) {
  try {
    const { streams } = await getCollections();
    const ids = await streams
      .find({ chatId }, { projection: { id: 1 } })
      .sort({ createdAt: 1 })
      .toArray();
    return ids.map(({ id }) => id);
  } catch (_error) {
    if (_error instanceof ChatbotError) {
      throw _error;
    }
    throw new ChatbotError(
      "bad_request:database",
      "Failed to get stream ids by chat id"
    );
  }
}
