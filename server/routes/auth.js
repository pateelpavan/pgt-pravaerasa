const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getUserByEmail, getUserById, insertUser, updateUserById } = require('../db');
const { authenticateToken, JWT_SECRET } = require('../middleware/auth');

const ADMIN_LOGIN_ID = process.env.ADMIN_LOGIN_ID || 'PAVERASAPVTLTD';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Paverasa@@.PVTLTD';

// POST /api/auth/register
// Registers user ONLY — no default project, milestones, or EMI details are created.
// Account starts with approved: false until an administrator approves & configures it.
router.post('/register', async (req, res) => {
  try {
    const { name, email, phone, company, password, confirmPassword } = req.body;

    if (!name || !email || !phone || !company || !password) {
      return res.status(400).json({ success: false, message: 'All fields are required.' });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Passwords do not match.' });
    }

    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }

    const existingUser = await getUserByEmail(email);
    if (existingUser) {
      return res.status(409).json({ success: false, message: 'An account with this email already exists.' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const newUser = await insertUser({
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
      name: name.trim(),
      email: email.trim().toLowerCase(),
      phone: phone.trim(),
      company: company.trim(),
      password: hashedPassword,
      role: 'client',
      approved: false,
      approvedAt: null,
      createdAt: new Date().toISOString()
    });

    const token = jwt.sign(
      {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        company: newUser.company,
        role: newUser.role
      },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.status(201).json({
      success: true,
      message: 'Registration successful! Your account is awaiting administrator approval.',
      token,
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        phone: newUser.phone,
        company: newUser.company,
        role: newUser.role,
        approved: Boolean(newUser.approved)
      }
    });
  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ success: false, message: 'Server error during registration.' });
  }
});

// POST /api/auth/login
// Universal login: checks hidden admin credentials first, then checks client database
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email / ID and password are required.' });
    }

    const trimmedIdentifier = email.trim();

    // 1. Check for Hidden Admin Credentials
    if (trimmedIdentifier === ADMIN_LOGIN_ID && password === ADMIN_PASSWORD) {
      const adminUser = {
        id: 'admin_master_1',
        name: 'Paverasa SuperAdmin',
        email: 'admin@paverasatechgrowth.com',
        role: 'admin',
        company: 'Paverasa Private Limited',
        approved: true
      };

      const token = jwt.sign(adminUser, JWT_SECRET, { expiresIn: '24h' });

      return res.json({
        success: true,
        message: 'Admin access verified.',
        token,
        user: adminUser
      });
    }

    // 2. Check for Client Login
    const clientUser = await getUserByEmail(trimmedIdentifier);

    if (!clientUser) {
      return res.status(401).json({ success: false, message: 'Invalid credentials. Please verify your email and password.' });
    }

    const isMatch = await bcrypt.compare(password, clientUser.password);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid credentials. Please verify your email and password.' });
    }

    const token = jwt.sign(
      {
        id: clientUser.id,
        name: clientUser.name,
        email: clientUser.email,
        company: clientUser.company,
        role: clientUser.role
      },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.json({
      success: true,
      message: 'Login successful!',
      token,
      user: {
        id: clientUser.id,
        name: clientUser.name,
        email: clientUser.email,
        phone: clientUser.phone,
        company: clientUser.company,
        role: clientUser.role,
        approved: Boolean(clientUser.approved)
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ success: false, message: 'Server error during login.' });
  }
});

// GET /api/auth/me
router.get('/me', authenticateToken, async (req, res) => {
  try {
    if (req.user.role === 'admin') {
      return res.json({
        success: true,
        user: req.user
      });
    }

    const user = await getUserById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const { password, ...safeUser } = user;
    res.json({ success: true, user: safeUser });
  } catch (error) {
    console.error('Auth me error:', error);
    res.status(500).json({ success: false, message: 'Failed to verify session.' });
  }
});

// POST /api/auth/change-password
router.post('/change-password', authenticateToken, async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmNewPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'All password fields are required.' });
    }

    if (newPassword !== confirmNewPassword) {
      return res.status(400).json({ success: false, message: 'New passwords do not match.' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
    }

    if (req.user.role === 'admin') {
      return res.status(400).json({ success: false, message: 'Admin master password cannot be changed via client portal.' });
    }

    const user = await getUserById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User record not found.' });
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: 'Current password does not match our records.' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashed = await bcrypt.hash(newPassword, salt);
    await updateUserById(req.user.id, { password: hashed });

    res.json({ success: true, message: 'Password updated successfully!' });
  } catch (error) {
    console.error('Password change error:', error);
    res.status(500).json({ success: false, message: 'Error updating password.' });
  }
});

module.exports = router;
