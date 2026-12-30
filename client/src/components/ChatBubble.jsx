import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../hooks/useAuth';
import apiClient from '../api/client';
import { socket } from '../api/socket';
import './ChatBubble.css';

export default function ChatBubble() {
  const { user } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [newMessage, setNewMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const seenKey = `vaultbank_seen_${user?._id}`;
  const [seenCount, setSeenCount] = useState(() => Number(localStorage.getItem(seenKey)) || 0);
  const messagesEndRef = useRef(null);

  const fetchMessages = async () => {
    try {
      const res = await apiClient.get('/customer/messages');
      setMessages(res.data.messages || []);
    } catch (err) {
      console.error('Fetch chat messages error:', err);
    }
  };

  useEffect(() => {
    if (user && user.role === 'customer') {
      fetchMessages();
      // Replies arrive live; the slow poll only covers a dropped connection
      socket.on('message:received', fetchMessages);
      const interval = setInterval(fetchMessages, 60000);
      return () => {
        socket.off('message:received', fetchMessages);
        clearInterval(interval);
      };
    }
  }, [user]);

  // Everything the manager wrote: their own messages and their replies
  const managerCount = messages.filter((m) => m.senderUserId?._id !== user?._id || m.isReplied).length;
  const unreadCount = Math.max(0, managerCount - seenCount);

  useEffect(() => {
    if (isOpen) {
      setSeenCount(managerCount);
      localStorage.setItem(seenKey, managerCount);
      scrollToBottom();
    }
  }, [isOpen, messages, managerCount, seenKey]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSendMessage = async (e) => {
    e.preventDefault();
    if (!newMessage.trim() || loading) return;

    setLoading(true);
    try {
      await apiClient.post('/customer/messages', { messageText: newMessage });
      setNewMessage('');
      await fetchMessages();
      scrollToBottom();
    } catch (err) {
      console.error('Send message error:', err);
      alert(err.response?.data?.message || 'Failed to send message.');
    } finally {
      setLoading(false);
    }
  };

  // Only customers have a chat bubble
  if (user?.role !== 'customer') return null;

  return (
    <div className={`chat-bubble-container ${isOpen ? 'active' : ''}`}>
      {/* Floating Action Button */}
      <button 
        className="chat-fab" 
        onClick={() => setIsOpen(!isOpen)}
        aria-label="Chat with Branch Manager"
      >
        {isOpen ? (
          <span className="close-icon">✕</span>
        ) : (
          <span className="chat-icon">💬</span>
        )}
        {unreadCount > 0 && !isOpen && (
          <span className="chat-badge">{unreadCount}</span>
        )}
      </button>

      {/* Expanded Chat Window */}
      {isOpen && (
        <div className="chat-drawer">
          <div className="chat-header">
            <div className="chat-header-avatar">🧑‍💼</div>
            <div className="chat-header-info">
              <h4>Relationship Manager</h4>
            </div>
            <button className="chat-close-btn" onClick={() => setIsOpen(false)}>✕</button>
          </div>

          <div className="chat-body">
            {messages.length === 0 ? (
              <div className="chat-empty">
                <p>No message history. Type a message below to reach out to your Relationship Manager.</p>
              </div>
            ) : (
              <div className="chat-messages-list">
                {messages.map((msg) => {
                  const isManagerInitiated = msg.senderUserId?._id !== user._id;
                  
                  return (
                    <div key={msg._id} className="message-wrapper">
                      {isManagerInitiated ? (
                        // Message initiated by manager
                        <div className="message-bubble manager">
                          <div className="sender-name">Manager</div>
                          <div className="message-text">{msg.messageText}</div>
                          <div className="message-time">
                            {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </div>
                        </div>
                      ) : (
                        // Message initiated by customer
                        <>
                          <div className="message-bubble customer">
                            <div className="message-text">{msg.messageText}</div>
                            <div className="message-time">
                              {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </div>
                          </div>
                          
                          {/* Render manager reply to this message */}
                          {msg.isReplied && msg.replyText && (
                            <div className="message-bubble manager reply">
                              <div className="sender-name">Manager Reply</div>
                              <div className="message-text">{msg.replyText}</div>
                              <div className="message-time">
                                {new Date(msg.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>
            )}
          </div>

          <form onSubmit={handleSendMessage} className="chat-footer">
            <input
              type="text"
              placeholder="Ask a question or request assistance..."
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              disabled={loading}
              required
            />
            <button type="submit" className="chat-send-button" disabled={loading || !newMessage.trim()}>
              {loading ? '...' : '▶'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
