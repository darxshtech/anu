import { groq } from "@ai-sdk/groq";
import { createOpenAI } from "@ai-sdk/openai";
import { customProvider, gateway } from "ai";
import { isTestEnvironment } from "../constants";
import { ChatbotError } from "../errors";
import { titleModel } from "./models";

export const myProvider = isTestEnvironment
  ? (() => {
      const { chatModel, titleModel } = require("./models.mock");
      return customProvider({
        languageModels: {
          "chat-model": chatModel,
          "title-model": titleModel,
        },
      });
    })()
  : null;

export function getLanguageModel(modelId: string) {
  if (isTestEnvironment && myProvider) {
    return myProvider.languageModel(
      modelId === "title-model" ? "title-model" : "chat-model"
    );
  }

  const hasGroqKey = Boolean(process.env.GROQ_API_KEY);
  const hasGatewayKey = Boolean(process.env.AI_GATEWAY_API_KEY);
  const hasOpenRouterKey = Boolean(process.env.OPENROUTER_API_KEY);
  const openrouter = createOpenAI({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseURL: "https://openrouter.ai/api/v1",
  });

  if (modelId.startsWith("groq/")) {
    if (!hasGroqKey) {
      throw new ChatbotError("bad_request:chat", "GROQ_API_KEY is not set");
    }
    return groq(modelId.replace(/^groq\//, ""));
  }

  if (modelId.startsWith("openrouter/")) {
    if (!hasOpenRouterKey) {
      throw new ChatbotError(
        "bad_request:chat",
        "OPENROUTER_API_KEY is not set"
      );
    }
    return openrouter(modelId.replace(/^openrouter\//, ""));
  }

  if (hasGroqKey && !hasGatewayKey) {
    return groq("llama-3.1-8b-instant");
  }

  if (!hasGatewayKey) {
    throw new ChatbotError("bad_request:chat", "No AI provider key configured");
  }

  return gateway.languageModel(modelId);
}

export function getTitleModel() {
  if (isTestEnvironment && myProvider) {
    return myProvider.languageModel("title-model");
  }
  if (titleModel.id.startsWith("groq/")) {
    if (!process.env.GROQ_API_KEY) {
      throw new ChatbotError("bad_request:chat", "GROQ_API_KEY is not set");
    }
    return groq(titleModel.id.replace(/^groq\//, ""));
  }
  if (titleModel.id.startsWith("openrouter/")) {
    if (!process.env.OPENROUTER_API_KEY) {
      throw new ChatbotError(
        "bad_request:chat",
        "OPENROUTER_API_KEY is not set"
      );
    }
    const openrouter = createOpenAI({
      apiKey: process.env.OPENROUTER_API_KEY,
      baseURL: "https://openrouter.ai/api/v1",
    });
    return openrouter(titleModel.id.replace(/^openrouter\//, ""));
  }
  return gateway.languageModel(titleModel.id);
}
