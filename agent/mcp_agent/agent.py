"""
This is the main entry point for the agent.
It defines the workflow graph, state, tools, nodes and edges.
"""

from typing_extensions import Literal, TypedDict, Dict, List, Any, Union, Optional
from langchain_openai import ChatOpenAI
from langchain_core.runnables import RunnableConfig
from langgraph.graph import StateGraph, END
from langgraph.types import Command
from copilotkit import CopilotKitState
from langchain_mcp_adapters.client import MultiServerMCPClient
from langgraph.prebuilt import create_react_agent
from copilotkit.langgraph import (copilotkit_exit)
from mcp_agent.policy import validate_config
from mcp_agent.errors import mcp_boundary, protect_mcp_tools

# Define the connection type structures
class StdioConnection(TypedDict):
    command: str
    args: List[str]
    transport: Literal["stdio"]

class SSEConnection(TypedDict):
    url: str
    transport: Literal["sse"]

# Type for MCP configuration
MCPConfig = Dict[str, Union[StdioConnection, SSEConnection]]

# Type for OpenAI API key
OpenAIKey = str

class AgentState(CopilotKitState):
    """
    Here we define the state of the agent

    In this instance, we're inheriting from CopilotKitState, which will bring in
    the CopilotKitState fields. We're also adding a custom field, `mcp_config`,
    which will be used to configure MCP services for the agent.
    """
    # Define mcp_config as an optional field without skipping validation
    mcp_config: Optional[MCPConfig]
    openai_api_key: Optional[str]

# No browser-configured tools are enabled by default.
DEFAULT_MCP_CONFIG: MCPConfig = {}

async def chat_node(state: AgentState, config: RunnableConfig) -> Command[Literal["__end__"]]:
    """
    This is a simplified agent that uses the ReAct agent as a subgraph.
    It handles both chat responses and tool execution in one node.
    """
    # Get MCP configuration from state, or use the default config if not provided
    mcp_config = validate_config(state.get("mcp_config", DEFAULT_MCP_CONFIG))
    # Get OpenAI API key from state
    openai_api_key = state.get("openai_api_key") 

    # Set up the MCP client and tools using the configuration from state.
    # Since langchain-mcp-adapters 0.1.0 the client is not a context manager;
    # get_tools() opens a session per tool call.
    mcp_client = MultiServerMCPClient(mcp_config)
    with mcp_boundary():
        mcp_tools = await mcp_client.get_tools()
    protect_mcp_tools(mcp_tools)

    # Create the react agent
    model = ChatOpenAI(model="gpt-4o", api_key=openai_api_key)
    react_agent = create_react_agent(model, mcp_tools)

    # Prepare messages for the react agent
    agent_input = {
        "messages": state["messages"]
    }

    # Run the react agent subgraph with our input
    agent_response = await react_agent.ainvoke(agent_input)

    # Update the state with the new messages
    updated_messages = state["messages"] + agent_response.get("messages", [])
    await copilotkit_exit(config)
    # End the graph with the updated messages
    # added the openai_api_keyand the mcp_config to modify the state
    return Command(
        goto=END,
        update={
            "messages": updated_messages,
            "openai_api_key": state.get("openai_api_key"),
            "mcp_config": state.get("mcp_config", DEFAULT_MCP_CONFIG)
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
