const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const PORT = process.env.PORT || 3000;

app.use(express.static('public'));

const sessions = new Map();
const socketToSession = new Map();

function generatePairCode() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

function calculateGridLayout(totalDevices) {
  const rows = Math.ceil(Math.sqrt(totalDevices));
  const cols = Math.ceil(totalDevices / rows);
  return { rows, cols };
}

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('create-session', (callback) => {
    const pairCode = generatePairCode();
    const sessionId = uuidv4();
    
    const session = {
      id: sessionId,
      pairCode: pairCode,
      hostSocketId: socket.id,
      clients: [{
        id: socket.id,
        isHost: true,
        gridPosition: { row: 0, col: 0 }
      }],
      state: {
        video: null,
        controlBar: { position: { x: 50, y: 50 } },
        fullscreen: false,
        mousePositions: {},
        dragState: null,
        drawing: {
          isActive: false,
          canvasData: null,
          toolSettings: {
            color: '#000000',
            size: 5
          }
        }
      }
    };
    
    sessions.set(sessionId, session);
    socketToSession.set(socket.id, sessionId);
    
    socket.join(sessionId);
    
    console.log(`Session created: ${sessionId}, Pair Code: ${pairCode}`);
    
    callback({
      success: true,
      sessionId: sessionId,
      pairCode: pairCode
    });
  });

  socket.on('join-session', (pairCode, gridPosition, callback) => {
    if (typeof gridPosition === 'function') {
      callback = gridPosition;
      gridPosition = null;
    }
    
    let foundSession = null;
    
    for (const [sessionId, session] of sessions) {
      if (session.pairCode.toUpperCase() === pairCode.toUpperCase()) {
        foundSession = session;
        break;
      }
    }
    
    if (!foundSession) {
      callback({
        success: false,
        error: '配对码无效，请检查后重试'
      });
      return;
    }
    
    const totalDevices = foundSession.clients.length + 1;
    const layout = calculateGridLayout(totalDevices);
    
    let row, col;
    
    if (gridPosition) {
      row = parseInt(gridPosition.row) || 0;
      col = parseInt(gridPosition.col) || 0;
      
      const positionOccupied = foundSession.clients.some(
        c => c.gridPosition.row === row && c.gridPosition.col === col
      );
      
      if (positionOccupied) {
        callback({
          success: false,
          error: `网格坐标 (${row}, ${col}) 已被占用，请选择其他位置`
        });
        return;
      }
      
      const newLayout = calculateGridLayout(Math.max(totalDevices, row + 1, col + 1));
      if (row >= newLayout.rows || col >= newLayout.cols) {
        const maxRow = Math.max(...foundSession.clients.map(c => c.gridPosition.row), 0);
        const maxCol = Math.max(...foundSession.clients.map(c => c.gridPosition.col), 0);
        callback({
          success: false,
          error: `网格坐标超出范围，当前最大可用范围: (${maxRow + 1}, ${maxCol + 1})`
        });
        return;
      }
    } else {
      const clientIndex = foundSession.clients.length;
      row = Math.floor(clientIndex / layout.cols);
      col = clientIndex % layout.cols;
    }
    
    const newClient = {
      id: socket.id,
      isHost: false,
      gridPosition: { row, col }
    };
    
    foundSession.clients.push(newClient);
    socketToSession.set(socket.id, foundSession.id);
    
    socket.join(foundSession.id);
    
    io.to(foundSession.id).emit('session-updated', {
      clients: foundSession.clients,
      gridLayout: layout,
      state: foundSession.state
    });
    
    console.log(`Client ${socket.id} joined session ${foundSession.id} at position (${row}, ${col})`);
    
    callback({
      success: true,
      sessionId: foundSession.id,
      gridPosition: { row, col },
      gridLayout: layout,
      clients: foundSession.clients,
      state: foundSession.state
    });
  });

  socket.on('update-state', (stateUpdate) => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    if (stateUpdate.video !== undefined) {
      if (session.state.video) {
        session.state.video = {
          ...session.state.video,
          ...stateUpdate.video
        };
      } else {
        session.state.video = stateUpdate.video;
      }
    }
    if (stateUpdate.controlBar !== undefined) {
      if (session.state.controlBar) {
        session.state.controlBar = {
          ...session.state.controlBar,
          ...stateUpdate.controlBar
        };
      } else {
        session.state.controlBar = stateUpdate.controlBar;
      }
    }
    if (stateUpdate.fullscreen !== undefined) {
      session.state.fullscreen = stateUpdate.fullscreen;
    }
    if (stateUpdate.mousePositions !== undefined) {
      session.state.mousePositions = {
        ...session.state.mousePositions,
        ...stateUpdate.mousePositions
      };
    }
    if (stateUpdate.dragState !== undefined) {
      session.state.dragState = stateUpdate.dragState;
    }
    if (stateUpdate.drawing !== undefined) {
      if (session.state.drawing) {
        session.state.drawing = {
          ...session.state.drawing,
          ...stateUpdate.drawing
        };
      } else {
        session.state.drawing = stateUpdate.drawing;
      }
    }
    
    io.to(sessionId).emit('state-updated', session.state);
  });

  socket.on('mouse-move', (data) => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    const client = session.clients.find(c => c.id === socket.id);
    if (!client) return;
    
    session.state.mousePositions[socket.id] = {
      x: data.x,
      y: data.y,
      gridPosition: client.gridPosition
    };
    
    io.to(sessionId).emit('mouse-moved', {
      clientId: socket.id,
      x: data.x,
      y: data.y,
      gridPosition: client.gridPosition
    });
  });

  socket.on('drag-start', (data) => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    const client = session.clients.find(c => c.id === socket.id);
    if (!client) return;
    
    session.state.dragState = {
      startX: data.x,
      startY: data.y,
      initialX: data.startX,
      initialY: data.startY,
      type: data.type || 'video',
      gridPosition: client.gridPosition
    };
    
    io.to(sessionId).emit('drag-started', session.state.dragState);
  });

  socket.on('drag-move', (data) => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session || !session.state.dragState) return;
    
    const client = session.clients.find(c => c.id === socket.id);
    if (!client) return;
    
    const dragState = session.state.dragState;
    const deltaX = data.x - dragState.startX;
    const deltaY = data.y - dragState.startY;
    
    const newX = dragState.initialX + deltaX;
    const newY = dragState.initialY + deltaY;
    
    io.to(sessionId).emit('drag-moved', {
      x: newX,
      y: newY,
      type: dragState.type,
      gridPosition: client.gridPosition
    });
  });

  socket.on('drag-end', () => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    session.state.dragState = null;
    
    io.to(sessionId).emit('drag-ended');
  });

  socket.on('draw-start', (data) => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    const client = session.clients.find(c => c.id === socket.id);
    if (!client) return;
    
    io.to(sessionId).emit('draw-started', {
      x: data.x,
      y: data.y,
      gridPosition: client.gridPosition,
      color: data.color,
      size: data.size
    });
  });

  socket.on('draw-move', (data) => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    const client = session.clients.find(c => c.id === socket.id);
    if (!client) return;
    
    io.to(sessionId).emit('draw-moved', {
      x: data.x,
      y: data.y,
      gridPosition: client.gridPosition
    });
  });

  socket.on('draw-end', () => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    io.to(sessionId).emit('draw-ended');
  });

  socket.on('canvas-update', (data) => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    if (data.canvasData) {
      session.state.drawing.canvasData = data.canvasData;
    }
    
    io.to(sessionId).emit('canvas-updated', {
      canvasData: data.canvasData
    });
  });

  socket.on('clear-canvas', () => {
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    session.state.drawing.canvasData = null;
    
    io.to(sessionId).emit('canvas-cleared');
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
    
    const sessionId = socketToSession.get(socket.id);
    if (!sessionId) return;
    
    const session = sessions.get(sessionId);
    if (!session) return;
    
    if (session.hostSocketId === socket.id) {
      io.to(sessionId).emit('session-ended');
      sessions.delete(sessionId);
      session.clients.forEach(client => {
        socketToSession.delete(client.id);
      });
      console.log(`Session ${sessionId} ended (host disconnected)`);
    } else {
      session.clients = session.clients.filter(c => c.id !== socket.id);
      delete session.state.mousePositions[socket.id];
      
      const totalDevices = session.clients.length;
      const layout = calculateGridLayout(totalDevices);
      
      session.clients.forEach((client, index) => {
        const row = Math.floor(index / layout.cols);
        const col = index % layout.cols;
        client.gridPosition = { row, col };
      });
      
      io.to(sessionId).emit('session-updated', {
        clients: session.clients,
        gridLayout: layout,
        state: session.state
      });
      
      console.log(`Client ${socket.id} left session ${sessionId}`);
    }
    
    socketToSession.delete(socket.id);
  });
});

server.listen(PORT, () => {
  console.log(`多屏互动服务器运行在 http://localhost:${PORT}`);
  console.log(`主机页面: http://localhost:${PORT}/host.html`);
  console.log(`从机页面: http://localhost:${PORT}/client.html`);
});
