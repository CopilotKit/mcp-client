"""
This is the main entry point for the agent.
It defines the workflow graph, state, tools, nodes and edges.
"""

import asyncio
from typing import Literal

from copilotkit import CopilotKitState
from copilotkit.langgraph import copilotkit_exit
from langchain_core.runnables import RunnableConfig
from langchain_mcp_adapters.client import MultiServerMCPClient
from langchain_openai import ChatOpenAI
from langgraph.graph import END, StateGraph
from langgraph.prebuilt import create_react_agent
from langgraph.types import Command

from mcp_agent.catalog import resolve_endpoints
from mcp_agent.errors import (
    MCP_OPERATION_TIMEOUT_SECONDS,
    mcp_boundary,
    protect_mcp_tools,
)


class AgentState(CopilotKitState):
    # Connection configuration and endpoint secrets belong only to server env.
    mcp_endpoint_ids: list[str]
    openai_api_key: str | None


async def chat_node(
    state: AgentState, config: RunnableConfig
) -> Command[Literal["__end__"]]:
    """
    This is a simplified agent that uses the ReAct agent as a subgraph.
    It handles both chat responses and tool execution in one node.
    """
    # Resolve only server-owned catalog entries from opaque state IDs.
    mcp_config = resolve_endpoints(state)
    # Get OpenAI API key from state
    openai_api_key = state.get("openai_api_key")

    # Keep resolved connection data local to this node.
    # Since langchain-mcp-adapters 0.1.0 the client is not a context manager;
    # get_tools() opens a session per tool call.
    mcp_client = MultiServerMCPClient(mcp_config)
    with mcp_boundary():
        async with asyncio.timeout(MCP_OPERATION_TIMEOUT_SECONDS):
            mcp_tools = await mcp_client.get_tools()
    protect_mcp_tools(mcp_tools)

    # Create the react agent
    model = ChatOpenAI(model="gpt-4o", api_key=openai_api_key)
    react_agent = create_react_agent(model, mcp_tools)

    # Prepare messages for the react agent
    agent_input = {"messages": state["messages"]}

    # Run the react agent subgraph with our input
    agent_response = await react_agent.ainvoke(agent_input)

    # Update the state with the new messages
    updated_messages = state["messages"] + agent_response.get("messages", [])
    await copilotkit_exit(config)
    # End the graph with the updated messages
    # Only opaque endpoint IDs return to graph state.
    return Command(
        goto=END,
        update={
            "messages": updated_messages,
            "openai_api_key": state.get("openai_api_key"),
            "mcp_endpoint_ids": state.get("mcp_endpoint_ids", []),
        },
    )


# Define the workflow graph with only a chat node
workflow = StateGraph(AgentState)
workflow.add_node("chat_node", chat_node)
workflow.set_entry_point("chat_node")

# Compile the workflow graph.
# No custom checkpointer: the LangGraph server (langgraph dev / platform)
# provides persistence and rejects a custom one.
graph = workflow.compile()
