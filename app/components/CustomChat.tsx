'use client';

import React, { useState, useRef, useEffect, useMemo, useCallback, forwardRef, useImperativeHandle } from 'react';
// useCopilotChat (CopilotKit 1.92) does not return the agent or its messages.
// We need both to bind chats to threads and to restore saved chats, so we use
// useCopilotChatInternal, which returns the full chat API.
import { useCopilotChatInternal } from "@copilotkit/react-core";
import { useCopilotContext } from "@copilotkit/react-core";
import { Role, TextMessage } from "@copilotkit/runtime-client-gql";
import { ArrowUp, Settings, Plus, PanelLeft, PanelLeftDashed, CircleStop } from 'lucide-react';
import ReactMarkdown, { Components } from 'react-markdown';
import { v4 as uuidv4, validate as isUuid } from 'uuid';

// Constants
const CHAT_HISTORY_KEY = 'chat-history';

// Chat messages in CopilotKit 1.92 are AG-UI messages (plain objects with
// id, role, content and, for assistant messages, toolCalls).
type ChatMessage = ReturnType<typeof useCopilotChatInternal>["messages"][number];

const AGUI_ROLES = new Set(['user', 'assistant', 'tool', 'system', 'developer']);

// Read the messages of a saved chat.
// - Chats saved by older versions of this app (CopilotKit 1.6) hold GraphQL
//   message records. They have a `type` field. We keep only their text.
// - Chats saved now hold raw AG-UI messages. We keep them as they are,
//   including tool calls and tool results, but drop UI placeholders and tool
//   results whose tool call is missing.
const restoreSavedMessages = (messages: unknown): ChatMessage[] => {
  if (!Array.isArray(messages)) return [];
  const restored: ChatMessage[] = [];
  const toolCallIds = new Set<string>();
  for (const message of messages) {
    if (message === null || typeof message !== 'object') continue;
    const record = message as Record<string, unknown>;
    const id = typeof record.id === 'string' && record.id ? record.id : uuidv4();
    if ('type' in record) {
      const { role, content } = record;
      if ((role === 'user' || role === 'assistant') && typeof content === 'string' && content.trim() !== '') {
        restored.push({ id, role, content } as ChatMessage);
      }
      continue;
    }
    if (typeof record.role !== 'string' || !AGUI_ROLES.has(record.role)) continue;
    if (record.name === 'coagent-state-render') continue;
    if (record.role === 'tool' && !(typeof record.toolCallId === 'string' && toolCallIds.has(record.toolCallId))) continue;
    if (record.role === 'assistant' && Array.isArray(record.toolCalls)) {
      for (const toolCall of record.toolCalls) {
        if (toolCall && typeof toolCall === 'object' && typeof (toolCall as { id?: unknown }).id === 'string') {
          toolCallIds.add((toolCall as { id: string }).id);
        }
      }
    }
    restored.push({ ...record, id } as ChatMessage);
  }
  return restored;
};

interface ChatSession {
  id: string;
  threadId: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

interface CustomChatProps {
  onSettingsClick?: () => void;
  isSidebarOpen: boolean;
  onSidebarToggle: () => void;
  hasApiKey?: boolean;
}

// Helper function to get time-based greeting
const getTimeBasedGreeting = (): React.ReactNode => {
  // Static greeting about CopilotKit MCP Client
  return (
    <div className="text-center">
      <h1 className="text-2xl md:text-3xl font-bold text-gray-900">
        👋 Welcome to <span className="text-blue-900">CopilotKit Open MCP Client</span>
      </h1>
      <p className="mt-3 text-base md:text-lg text-gray-600">
        Select an operator-approved MCP endpoint in settings, then start chatting.
        <span className="text-yellow-500 font-semibold ml-1">Enjoy! 😊</span>
      </p>
    </div>
  );
  /*
  const currentHour = new Date().getHours();
  const random = Math.floor(Math.random() * 4); // Random number 0-3 for variety
  
  // Morning greetings (5 AM to 12 PM)
  if (currentHour >= 5 && currentHour < 12) {
    const morningGreetings = [
      "☀️ Rise and shine!",
      "🌅 Good morning!",
      "🌞 Morning! Ready for today?",
      "🐦 Hello, early bird!"
    ];
    return morningGreetings[random];
  } 
  // Afternoon greetings (12 PM to 5 PM)
  else if (currentHour >= 12 && currentHour < 17) {
    const afternoonGreetings = [
      "🌤️ Good afternoon!",
      "👋 Hey there!",
      "🕑 Afternoon!",
      "☕ Coffee time?"
    ];
    return afternoonGreetings[random];
  } 
  // Evening greetings (5 PM to 9 PM)
  else if (currentHour >= 17 && currentHour < 21) {
    const eveningGreetings = [
      "🌆 How was your day?",
      "🌙 Good evening!",
      "✨ Evening!",
      "🛋️ Winding down?"
    ];
    return eveningGreetings[random];
  } 
  // Late night greetings (9 PM to 5 AM)
  else {
    const lateNightGreetings = [
      "💻 Working late?",
      "🌜 Still up?",
      "🔥 Burning the midnight oil?",
      "🦉 Hello, night owl!"
    ];
    return lateNightGreetings[random];
  }
  */
};

export const CustomChat = forwardRef<{ handleNewChat: () => void, handleSidebarToggle: () => void }, CustomChatProps>((props, ref) => {
  const { onSettingsClick, isSidebarOpen, onSidebarToggle, hasApiKey = true } = props;
  const { messages, appendMessage, isLoading, stopGeneration, agent, isAvailable } = useCopilotChatInternal();
  const { setThreadId } = useCopilotContext();
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [inputValue, setInputValue] = useState('');
  const [greeting, setGreeting] = useState<React.ReactNode>('Hello!');
  
  // Chat history state
  const [chatHistory, setChatHistory] = useState<ChatSession[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);

  // Add state for dropdown menu and rename functionality
  const [activeDropdownId, setActiveDropdownId] = useState<string | null>(null);
  const [isRenaming, setIsRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  // Add ref for click outside detection
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Handle click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setActiveDropdownId(null);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const handleRename = (chatId: string) => {
    const chat = chatHistory.find(c => c.id === chatId);
    if (chat) {
      setRenameValue(chat.title);
      setIsRenaming(chatId);
      setActiveDropdownId(null);
    }
  };

  const handleRenameSubmit = (chatId: string) => {
    if (renameValue.trim()) {
      setChatHistory(prev => prev.map(chat => 
        chat.id === chatId 
          ? { ...chat, title: renameValue.trim() }
          : chat
      ));
      setIsRenaming(null);
      setRenameValue('');
    }
  };

  const handleDropdownToggle = (chatId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveDropdownId(activeDropdownId === chatId ? null : chatId);
  };

  // Each chat is bound to one thread ID. That ID is the one the agent uses for
  // its runs, so the saved chat and the LangGraph thread always match.
  //
  // selectedThreadId: the thread the agent should be on now.
  // readyThreadId: the selected thread, once the agent is connected to it and
  //   the chat's saved messages are restored. We only send and save on it.
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [readyThreadId, setReadyThreadId] = useState<string | null>(null);
  const [pendingMessage, setPendingMessage] = useState<{ threadId: string; content: string } | null>(null);
  // True from the moment a queued message goes to the agent until its run ends.
  const [sending, setSending] = useState(false);
  const chatHistoryRef = useRef<ChatSession[]>([]);
  chatHistoryRef.current = chatHistory;
  // True once the agent has gone through a (re)connect after the last thread
  // switch. Until then, isAvailable may still describe the previous thread.
  const connectedSinceSelectRef = useRef(false);
  const isAvailableRef = useRef(isAvailable);
  isAvailableRef.current = isAvailable;

  const selectThread = useCallback((threadId: string) => {
    // If the agent is connected now, wait for the reconnect to the new thread.
    // If it is not, the next connect is already for the new thread.
    connectedSinceSelectRef.current = !isAvailableRef.current;
    setReadyThreadId(null);
    setSelectedThreadId(threadId);
    setThreadId(threadId);
  }, [setThreadId]);

  useEffect(() => {
    if (!isAvailable) connectedSinceSelectRef.current = true;
  }, [isAvailable]);

  // Mark the selected thread ready once the agent is connected to it, and put
  // back the chat's saved messages if the agent did not load any.
  useEffect(() => {
    if (!agent || !isAvailable || !selectedThreadId) return;
    if (readyThreadId === selectedThreadId || !connectedSinceSelectRef.current) return;
    if (agent.threadId !== selectedThreadId) return;
    const saved = chatHistoryRef.current.find(chat => chat.threadId === selectedThreadId)?.messages ?? [];
    if (agent.messages.length === 0 && saved.length > 0) {
      agent.setMessages(saved);
    }
    setReadyThreadId(selectedThreadId);
  }, [agent, isAvailable, selectedThreadId, readyThreadId, messages]);

  // Only show messages of the ready thread, never those of a thread we are
  // leaving.
  const visibleMessages = useMemo<ChatMessage[]>(
    () => (readyThreadId !== null && readyThreadId === selectedThreadId ? messages ?? [] : []),
    [messages, readyThreadId, selectedThreadId]
  );

  // Load chat history from localStorage
  useEffect(() => {
    let history: ChatSession[] = [];
    try {
      const savedHistory = localStorage.getItem(CHAT_HISTORY_KEY);
      if (savedHistory) {
        history = (JSON.parse(savedHistory) as ChatSession[]).map(chat => ({
          ...chat,
          // LangGraph needs a UUID thread ID. Older versions of this app
          // saved `thread-<id>` for some chats. Give those (and chats with no
          // ID) a fresh UUID. Their saved messages stay and are restored.
          threadId: typeof chat.threadId === 'string' && isUuid(chat.threadId) ? chat.threadId : uuidv4(),
          messages: restoreSavedMessages(chat.messages)
        }));
      }
    } catch (error) {
      console.error("Error loading chat history:", error);
      history = [];
    }
    chatHistoryRef.current = history;
    setChatHistory(history);
    setHistoryLoaded(true);
    // Open the most recent chat, or get a fresh thread for the first message.
    if (history.length > 0) {
      setActiveChatId(history[0].id);
      selectThread(history[0].threadId);
    } else {
      selectThread(uuidv4());
    }
    // Run once on mount: the saved history is read only at start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save chat history to localStorage (only after it was loaded, so the empty
  // first render does not overwrite it)
  useEffect(() => {
    if (!historyLoaded) return;
    try {
      localStorage.setItem(CHAT_HISTORY_KEY, JSON.stringify(chatHistory));
    } catch (error) {
      console.error("Error saving chat history:", error);
    }
  }, [chatHistory, historyLoaded]);

  // The one writer of chat messages: store the agent's raw messages into the
  // chat that owns the ready thread.
  useEffect(() => {
    if (!agent || !readyThreadId || agent.threadId !== readyThreadId) return;
    const rawMessages = agent.messages as ChatMessage[];
    const owner = chatHistoryRef.current.find(chat => chat.threadId === readyThreadId);
    if (!owner || JSON.stringify(owner.messages) === JSON.stringify(rawMessages)) return;
    setChatHistory(prev => prev.map(chat =>
      chat.threadId === readyThreadId
        ? { ...chat, messages: rawMessages, updatedAt: Date.now() }
        : chat
    ));
  }, [agent, readyThreadId, messages]);

  // Send a queued message once the agent is ready on its thread.
  useEffect(() => {
    if (!pendingMessage || !agent) return;
    if (readyThreadId !== pendingMessage.threadId || agent.threadId !== pendingMessage.threadId) return;
    setPendingMessage(null);
    setSending(true);
    Promise.resolve(appendMessage(new TextMessage({ content: pendingMessage.content, role: Role.User })))
      .catch((error) => console.error("Error sending message:", error))
      .finally(() => setSending(false));
  }, [pendingMessage, readyThreadId, agent, appendMessage]);

  // A message is queued or a run is still going. While this is true, the user
  // can type the next message but cannot submit it, so no message is lost.
  // isLoading is also true while the agent connects to a thread. We count it
  // only once the thread is ready, so the first message can be queued during
  // a connect.
  const threadReady = readyThreadId !== null && readyThreadId === selectedThreadId;
  const isBusy = sending || pendingMessage !== null || (threadReady && isLoading);

  useEffect(() => {
    // Focus input when component mounts, messages change, or new chat is created
    if (inputRef.current && !isLoading) {
      inputRef.current.focus();
    }
  }, [visibleMessages, isLoading]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    // Set the greeting on the client side to avoid hydration errors
    setGreeting(getTimeBasedGreeting());
  }, []);

  useEffect(scrollToBottom, [visibleMessages]);

  const handleNewChat = () => {
    // Check if the current chat is already a new empty chat
    const currentChat = activeChatId ? chatHistory.find(chat => chat.id === activeChatId) : null;
    
    // If we're already in a new chat with no messages, don't create another one
    if (currentChat && currentChat.messages.length === 0) {
      return; // Already in a new chat, no need to create another one
    }
    
    const newChat: ChatSession = {
      id: Date.now().toString(),
      threadId: uuidv4(),  // A fresh, valid UUID for LangGraph Platform
      title: 'New Chat',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    setChatHistory(prev => [newChat, ...prev]);
    setActiveChatId(newChat.id);
    setPendingMessage(null);
    selectThread(newChat.threadId);
    setInputValue('');
  };

  useImperativeHandle(ref, () => ({
    handleNewChat,
    handleSidebarToggle: onSidebarToggle
  }));

  const loadChat = (chatId: string) => {
    const chat = chatHistory.find(c => c.id === chatId);
    if (chat && chatId !== activeChatId) {
      setActiveChatId(chatId);
      setPendingMessage(null);
      selectThread(chat.threadId);
    }
  };

  const deleteChat = (chatId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setChatHistory(prev => prev.filter(chat => chat.id !== chatId));
    if (activeChatId === chatId) {
      // Never reuse the deleted chat's thread: move the agent to a fresh one.
      setActiveChatId(null);
      setPendingMessage(null);
      selectThread(uuidv4());
    }
  };

  const sendMessage = () => {
    const content = inputValue.trim();
    if (!content || !selectedThreadId || isBusy) return;
    let threadId = activeChatId ? chatHistory.find(chat => chat.id === activeChatId)?.threadId : undefined;
    if (!threadId) {
      // Create a new chat. Use the selected thread if no chat owns it yet
      // (a fresh thread from page load, "New chat" or delete), else a new one.
      const selectedIsFree = !chatHistory.some(chat => chat.threadId === selectedThreadId);
      threadId = selectedIsFree ? selectedThreadId : uuidv4();
      const newChat: ChatSession = {
        id: Date.now().toString(),
        threadId,
        title: content.length > 15 ? `${content.slice(0, 15)}...` : content,
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      setChatHistory(prev => [newChat, ...prev]);
      setActiveChatId(newChat.id);
      if (threadId !== selectedThreadId) selectThread(threadId);
    } else {
      // Update title if this is the first message in the chat
      setChatHistory(prev => prev.map(chat => {
        if (chat.id === activeChatId && chat.messages.length === 0) {
          return {
            ...chat,
            title: content.length > 35 ? `${content.slice(0, 35)}...` : content
          };
        }
        return chat;
      }));
    }
    // Sent by the effect above once the agent is ready on this thread.
    setPendingMessage({ threadId, content });
    setInputValue('');
  };

  const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setInputValue(event.target.value);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  };

  const handleSettingsClick = () => {
    if (onSettingsClick) {
      onSettingsClick();
    }
  };

  const markdownComponents: Components = {
    a: ({ children, ...props }) => (
      <a target="_blank" rel="noopener noreferrer" {...props}>
        {children}
      </a>
    )
  };

  return (
    <div className="flex h-full bg-[#F5F8FF]">
      {/* Chat History Sidebar */}
      <div className={`${isSidebarOpen ? 'w-72' : 'w-0'} h-screen fixed left-0 top-0 bg-[#FFFBF5] border-r border-gray-200 transition-all duration-300 overflow-hidden z-[10]`}>
        <div className="pt-24 p-4">
          <button
            onClick={handleNewChat}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-[#6666FC] font-bold rounded-md hover:text-[#120635] transition-colors text-sm"
          >
            <div className="bg-[#6666FC] hover:bg-[#120635] rounded-full p-1">
              <Plus size={16} className="text-white" />
            </div>
            New chat
          </button>
        </div>
        <div className="overflow-y-auto h-[calc(100%-5rem)]">
          {chatHistory
            .filter(chat => chat.messages.length > 0) // Only show chats with messages
            .map((chat) => (
            <div
              key={chat.id}
              onClick={() => loadChat(chat.id)}
              className={`group flex items-center justify-between p-3 hover:bg-[#D4E1FF] cursor-pointer relative rounded-md mx-2 my-1 text-sm ${
                activeChatId === chat.id ? 'bg-[#D4E1FF]' : ''
              }`}
            >
              <div className="flex items-center gap-2 truncate flex-grow">
                {/* <MessageSquare size={18} /> */}
                {isRenaming === chat.id ? (
                  <form 
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleRenameSubmit(chat.id);
                    }}
                    className="flex-grow"
                    onClick={e => e.stopPropagation()}
                  >
                    <input
                      type="text"
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      className="w-full px-2 py-1 text-sm border rounded"
                      autoFocus
                      onBlur={() => handleRenameSubmit(chat.id)}
                    />
                  </form>
                ) : (
                  <span className="truncate">{chat.title}</span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={(e) => handleDropdownToggle(chat.id, e)}
                  className="opacity-0 group-hover:opacity-100 text-gray-500 hover:text-gray-700 p-1"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="1" />
                    <circle cx="12" cy="5" r="1" />
                    <circle cx="12" cy="19" r="1" />
                  </svg>
                </button>
                {activeDropdownId === chat.id && (
                  <div 
                    ref={dropdownRef}
                    className="fixed transform translate-y-12 translate-x-2 w-48 bg-white rounded-md shadow-lg py-1 z-50"
                    onClick={e => e.stopPropagation()}
                  >
                    <button
                      onClick={() => handleRename(chat.id)}
                      className="block w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                    >
                      Rename
                    </button>
                    <button
                      onClick={(e) => deleteChat(chat.id, e)}
                      className="block w-full text-left px-4 py-2 text-sm text-red-600 hover:bg-gray-100"
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
        <button
          onClick={onSidebarToggle}
          className="absolute top-4 left-4 text-gray-500 hover:text-gray-800"
        >
          {isSidebarOpen ? <PanelLeftDashed size={20} /> : <PanelLeft size={20} />}
        </button>
      </div>

      {/* Main Chat Area */}
      <div className={`flex-1 flex flex-col ${isSidebarOpen ? 'ml-64' : ''} transition-all duration-300`}>
        {/* Header */}
        <div className="fixed top-0 left-0 right-0 bg-[#faf9f5] p-4 flex justify-between items-center z-10">
          {!isSidebarOpen && (
            <button
              onClick={onSidebarToggle}
              className="text-gray-500 hover:text-gray-800"
            >
              <PanelLeft size={20} />
            </button>
          )}
          <h1 className="text-xl font-semibold"></h1>
          <button
            onClick={onSettingsClick}
            className="p-2 text-gray-600 hover:text-gray-900"
            aria-label="Open Settings"
          >
            <Settings className="h-6 w-6" />
          </button>
        </div>
        {/* Main content area */}
        <div className={`flex-grow flex flex-col ${visibleMessages.length === 0 ? 'justify-center' : 'justify-start'} max-w-3xl mx-auto w-full px-4 pb-12 h-[calc(100vh-120px)]`}>
          {/* Initial State: Centered Greeting  */}
          {visibleMessages.length === 0 ? (
            <div className="text-center -mt-64">
              <div className="flex justify-center items-center mb-8">
                <h1 className="text-2xl font-bold text-[#120635] font-serif whitespace-pre-line">{greeting}</h1>
              </div>
              {/* GitHub link */}
              <div className="flex justify-center items-center mb-8">
                <a 
                  href="https://github.com/CopilotKit/mcp-client" 
                  target="_blank" 
                  rel="noopener noreferrer"
                  className="flex items-center text-gray-600 hover:text-gray-900 transition-colors"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mr-2">
                    <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"></path>
                  </svg>
                  <span>View on GitHub</span>
                </a>
              </div>
              {/* Input area for initial state */}
              <div className="bg-white rounded-lg shadow-md border border-gray-400 overflow-hidden p-1 max-w-2xl mx-auto">
                <div className="relative">
                  <input
                    ref={inputRef}
                    type="text"
                    value={inputValue}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                    placeholder="How can I help you today?"
                    className="w-full px-4 py-4 border-none focus:outline-none focus:ring-0 text-gray-800"
                  />
                </div>
                <div className="flex justify-between items-center px-4 py-2">
                  <div className="flex items-center">
                    <button
                      onClick={handleSettingsClick}
                      className="text-gray-400 hover:text-gray-600"
                      title="Settings"
                    >
                      <Settings className="w-5 h-5" />
                    </button>
                  </div>
                  <div className="flex items-center">
                    <button
                      onClick={sendMessage}
                      disabled={isBusy || !inputValue.trim()}
                      className={`p-1.5 rounded-md ${inputValue.trim() ? 'bg-[#6666FC] text-white' : 'bg-[#120635] text-white'} hover:bg-[#6666FC] hover:text-white transition-colors`}
                    >
                      <ArrowUp className="w-5 h-5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            // Chat View: Messages Area
            <div style={{ msOverflowStyle: 'none', scrollbarWidth: 'none' }} className="flex-grow overflow-y-auto py-6 space-y-6 w-full [&::-webkit-scrollbar]:hidden max-h-full h-[calc(100vh-180px)]">
              {visibleMessages.map((msg) => {
                let contentToRender: React.ReactNode = null;
                let alignmentClass = 'justify-start'; // Default to assistant/left alignment

                // --- Inline Checks for Rendering Logic ---

                // USER MESSAGE
                if (msg.role === 'user' && typeof msg.content === 'string' && msg.content.trim() !== '') {
                  alignmentClass = 'justify-start';  
                  contentToRender = (
                    <div className="flex items-center gap-3">
                      <div className={`inline-flex items-center gap-2 max-w-3xl bg-[#D4E1FF] px-3 py-2 rounded-lg text-gray-800`}>
                        <div className="w-6 h-6 rounded-full bg-gray-700 flex items-center justify-center flex-shrink-0 p-1">
                          <span className="text-white font-bold text-sm">U</span>
                        </div>
                        <ReactMarkdown components={markdownComponents}>{msg.content}</ReactMarkdown>
                      </div>
                    </div>
                  );
                }
                // ASSISTANT MESSAGE: tool calls (for example MCP tools) and text
                else if (msg.role === 'assistant') {
                  const toolCalls = msg.toolCalls ?? [];
                  const text = typeof msg.content === 'string' ? msg.content.trim() : '';
                  if (toolCalls.length > 0 || text !== '') {
                    contentToRender = (
                      <div className="space-y-2">
                        {toolCalls.map((toolCall) => (
                          <div key={toolCall.id} className="text-sm text-gray-500 italic">
                            🔍️Using <span className="font-semibold">{toolCall.function.name}</span>...
                          </div>
                        ))}
                        {text !== '' && (
                          <div
                          className={`inline-block max-w-3xl text-gray-900 leading-relaxed text-lg prose prose-sm prose-gray max-w-none space-y-6`}
                          >
                            <ReactMarkdown components={markdownComponents}>{text}</ReactMarkdown>
                          </div>
                        )}
                      </div>
                    );
                  }
                }
                // --- End Inline Checks ---

                // Skip rendering if no displayable content could be determined for this message
                if (!contentToRender) {
                  return null;
                }

                return (
                  <div
                    key={msg.id}
                    className="w-full"
                  >
                    {/* Message bubble with alignment */}
                    <div className={`max-w-full flex ${alignmentClass}`}>
                      {contentToRender}
                    </div>
                  </div>
                );
              })}
              {/* Loading Indicator */}
              {isLoading && (
                <div className="w-full">
                  <div className="text-gray-400">
                    Thinking...
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} /> {/* Scroll anchor */}
            </div>
          )}
        </div>

        {/* Input Area: Only show in chat view (not initial state) */}
        {visibleMessages.length > 0 && (
          <div className="border-t border-gray-100 bg-[#faf9f5] w-full py-4">
            <div className="max-w-3xl mx-auto">
              {/* Input Row */}
              <div className="fixed bottom-5 bg-white rounded-lg shadow-sm border border-gray-400 overflow-hidden z-50 w-full max-w-3xl">
                <div className="relative">
                  <input
                    ref={inputRef}
                    type="text"
                    value={inputValue}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                    placeholder={hasApiKey ? "How can I help you today?" : "Please add your OpenAI API key to use the chat"}
                    className="w-full px-4 py-3 border-none focus:outline-none focus:ring-0 text-gray-800"
                    disabled={isLoading || !hasApiKey}
                  />
                  {/* Add overlay when API key is missing */}
                  {!hasApiKey && (
                    <div 
                      className="absolute inset-0 bg-gray-100 bg-opacity-60 flex items-center justify-center cursor-not-allowed"
                      onClick={onSettingsClick}
                    >
                      <div className="text-sm text-gray-600 font-medium flex items-center">
                        <span className="mr-2">Add API Key to unlock chat</span>
                        <button className="px-3 py-1 bg-[#120635] hover:bg-[#6666fc] text-white rounded-md text-xs">
                          Open Settings
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                <div className="flex justify-between items-center px-4 py-2">
                  <div className="flex items-center space-x-3">
                    <button
                      onClick={handleSettingsClick}
                      className="text-gray-400 hover:text-gray-600"
                      title="Settings"
                    >
                      <Settings className="w-5 h-5" />
                    </button>
                  </div>
                  <div className="flex items-center">
                    {isLoading ? (
                      <button
                        onClick={stopGeneration}
                        className="p-1.5 rounded-md bg-[#120635] text-white hover:bg-[#6666fc] transition-colors"
                        title="Stop Generation"
                      >
                        <CircleStop className="w-5 h-5" />
                      </button>
                    ) : (
                      <button
                        onClick={sendMessage}
                        disabled={isBusy || !inputValue.trim() || !hasApiKey}
                        className={`p-1.5 rounded-md ${inputValue.trim() && hasApiKey ? 'bg-[#6666FC] text-white' : 'bg-[#120635] text-white'} hover:bg-[#6666FC] hover:text-white transition-colors`}
                      >
                        <ArrowUp className="w-5 h-5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

CustomChat.displayName = 'CustomChat';
