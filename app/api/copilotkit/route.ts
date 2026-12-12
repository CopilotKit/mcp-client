import {
    CopilotRuntime,
    copilotRuntimeNextJSAppRouterEndpoint,
    LangChainAdapter
} from "@copilotkit/runtime";
import { LangGraphAgent } from "@copilotkit/runtime/langgraph";
import { NextRequest } from "next/server";
import { ChatOpenAI } from "@langchain/openai";
import { graphState } from "../../utils/endpointSelection.mjs";

class CatalogAgent extends LangGraphAgent {
    run(input: Parameters<LangGraphAgent["run"]>[0]) {
        return super.run({ ...input, state: graphState(input.state) });
    }
}

// Configure runtime upfront - this doesn't depend on the API key
const runtime = new CopilotRuntime({
    agents: {
        // A helpful LLM agent.
        mcp_agent: new CatalogAgent({
            deploymentUrl: `${process.env.AGENT_DEPLOYMENT_URL || 'http://localhost:8123'}`,
            langsmithApiKey: process.env.LANGSMITH_API_KEY,
            graphId: 'mcp_agent',
        }),
    },
});

export const POST = async (req: NextRequest) => {
    // Extract the user's API key from the request headers
    const openaiApiKey = req.headers.get("x-openai-api-key");
    
    // Create model with the API key from headers
    const model = new ChatOpenAI({
        modelName: "gpt-4o-mini",
        temperature: 0,
        apiKey: openaiApiKey || process.env["OPENAI_API_KEY"],
    });
    
    // Create service adapter with the model
    const serviceAdapter = new LangChainAdapter({
        chainFn: async ({ messages, tools }) => {
            return model.bindTools(tools, { strict: true }).stream(messages);
        },
    });

    const { handleRequest } = copilotRuntimeNextJSAppRouterEndpoint({
        runtime,
        serviceAdapter,
        endpoint: "/api/copilotkit",
    });

    return handleRequest(req);
};
