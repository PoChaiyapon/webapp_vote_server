const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const fileUpload = require('express-fileupload');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const PORT = 3001;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../client')));
app.use(fileUpload({
    limits: { fileSize: 5 * 1024 * 1024 }, // 5MB max file size
    abortOnLimit: true,
    createParentPath: true
}));

// Data directory
const DATA_DIR = path.join(__dirname, '/data');
const CSV_FILE = path.join(DATA_DIR, 'votes.csv');

// สร้าง data directory ถ้ายังไม่มี
if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

// สร้างไฟล์ CSV ถ้ายังไม่มี
if (!fs.existsSync(CSV_FILE)) {
    fs.writeFileSync(CSV_FILE, 'Department,Vote,Timestamp\n', 'utf8');
}

// อ่านข้อมูลจาก CSV
function readVotes() {
    try {
        const data = fs.readFileSync(CSV_FILE, 'utf8');
        const lines = data.trim().split('\n').slice(1); // ข้าม header
        
        const votes = lines
            .filter(line => line.trim())
            .map(line => {
                const [department, vote, timestamp] = line.split(',');
                return { department, vote, timestamp };
            });
        
        return votes;
    } catch (error) {
        console.error('Error reading votes:', error);
        return [];
    }
}

// เขียนข้อมูลลง CSV
function writeVote(vote) {
    try {
        const line = `${vote.department},${vote.vote},${vote.timestamp}\n`;
        fs.appendFileSync(CSV_FILE, line, 'utf8');
        return { success: true };
    } catch (error) {
        console.error('Error writing vote:', error);
        return { success: false, error: 'Failed to write vote' };
    }
}

// Clear all votes
function clearAllVotes() {
    try {
        // Keep only the header
        fs.writeFileSync(CSV_FILE, 'Department,Vote,Timestamp\n', 'utf8');
        return { success: true };
    } catch (error) {
        console.error('Error clearing votes:', error);
        return { success: false, error: 'Failed to clear votes' };
    }
}

// Save departments to a file
function saveDepartments(departments) {
    try {
        const filePath = path.join(DATA_DIR, 'departments.json');
        fs.writeFileSync(filePath, JSON.stringify({ departments }, null, 2), 'utf8');
        return { success: true };
    } catch (error) {
        console.error('Error saving departments:', error);
        return { success: false, error: 'Failed to save departments' };
    }
}

// Get departments from file
function getDepartments() {
    try {
        const filePath = path.join(DATA_DIR, 'departments.json');
        console.log(filePath);
        if (fs.existsSync(filePath)) {
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            return data.departments || [];
        }
        return [];
    } catch (error) {
        console.error('Error reading departments:', error);
        return [];
    }
}

// API Endpoints

// GET - ดึงข้อมูลทั้งหมด
app.get('/api/votes', (req, res) => {
    const votes = readVotes();
    res.json({ votes });
});

// POST - บันทึกโหวต
app.post('/api/votes', (req, res) => {
    const vote = req.body;
    const result = writeVote(vote);
    // console.log(vote);
    
    if (result.success) {
        // Emit the updated votes to all connected clients
        const votes = readVotes();
        io.emit('votes_updated', votes);
        res.status(201).json({ message: 'Vote recorded successfully' });
    } else {
        res.status(400).json({ error: result.error });
    }
});

// GET - ส่งออกไฟล์ CSV
app.get('/api/export', (req, res) => {
    res.download(CSV_FILE, `department_votes_${new Date().toISOString().split('T')[0]}.csv`);
});

// DELETE - ลบข้อมูลทั้งหมด (สำหรับ reset)
app.delete('/api/votes', (req, res) => {
    const result = clearAllVotes();
    if (result.success) {
        io.emit('votes_updated', []);
        res.json({ message: 'All votes cleared successfully' });
    } else {
        res.status(500).json({ error: result.error });
    }
});

// POST - Clear all votes (alias for DELETE /api/votes)
app.post('/api/votes/clear', (req, res) => {
    const result = clearAllVotes();
    if (result.success) {
        io.emit('votes_updated', []);
        res.json({ message: 'All votes cleared successfully' });
    } else {
        res.status(500).json({ error: result.error });
    }
});

// GET - Get departments list
app.get('/api/departments', (req, res) => {
    const departments = getDepartments();
    res.json({ departments });
});

// POST - Upload departments from file
app.post('/api/departments/upload', (req, res) => {
    if (!req.files || !req.files.file) {
        return res.status(400).json({ error: 'No file uploaded' });
    }

    const file = req.files.file;
    const fileExt = path.extname(file.name).toLowerCase();
    
    try {
        let departments = [];
        
        if (fileExt === '.json') {
            const data = JSON.parse(file.data.toString('utf8'));
            departments = Array.isArray(data) ? data : (data.departments || []);
        } else if (fileExt === '.txt') {
            departments = file.data.toString('utf8')
                .split('\n')
                .map(line => line.trim())
                .filter(line => line.length > 0);
        } else {
            return res.status(400).json({ error: 'Unsupported file format. Please upload .json or .txt' });
        }

        // Validate departments
        if (!Array.isArray(departments) || departments.length === 0) {
            return res.status(400).json({ error: 'Invalid departments format' });
        }

        // Save departments
        const result = saveDepartments(departments);
        if (result.success) {
            // Notify all clients about the departments update
            io.emit('departments_updated', departments);
            res.json({ message: 'Departments updated successfully', departments });
        } else {
            throw new Error(result.error);
        }
    } catch (error) {
        console.error('Error processing file:', error);
        res.status(500).json({ error: 'Failed to process file: ' + error.message });
    }
});

// POST - Update departments
app.post('/api/departments', (req, res) => {
    const { departments } = req.body;
    
    if (!Array.isArray(departments) || departments.length === 0) {
        return res.status(400).json({ error: 'Invalid departments data' });
    }
    
    const result = saveDepartments(departments);
    if (result.success) {
        // Notify all clients about the departments update
        io.emit('departments_updated', departments);
        res.json({ message: 'Departments updated successfully', departments });
    } else {
        res.status(500).json({ error: result.error });
    }
});

// WebSocket connection
io.on('connection', (socket) => {
    console.log('New client connected');
    
    // Send current votes when a client connects
    const votes = readVotes();
    socket.emit('votes_updated', votes);

    socket.on('disconnect', () => {
        console.log('Client disconnected');
    });
});

// Start the server
server.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
    console.log(` CSV file location: ${CSV_FILE}`);
});