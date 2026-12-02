const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const {
  getDbDiagnostics,
  listUsers,
  getUserById,
  getUserByEmail,
  insertUser,
  updateUserById,
  deleteUserById,
  listProjects,
  getProjectByClientId,
  getProjectById,
  upsertProject,
  updateProjectById,
  listMeetings,
  getMeetingById,
  insertMeeting,
  updateMeetingById,
  deleteMeetingById,
  listPayments,
  getPaymentByClientId,
  upsertPayment,
  listInstallments,
  getInstallmentById,
  replaceClientInstallments,
  updateInstallmentById
} = require('../db');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const { sendPaymentDueReminder } = require('../services/mailer');

// All admin routes require admin role
router.use(authenticateToken, requireAdmin);

// GET /api/admin/overview
router.get('/overview', async (req, res) => {
  try {
    const [users, projects, payments, meetings] = await Promise.all([
      listUsers(),
      listProjects(),
      listPayments(),
      listMeetings()
    ]);

    const clients = users.filter(u => u.role === 'client');
    const totalClients = clients.length;
    const pendingApprovals = clients.filter(c => !c.approved).length;
    const activeProjects = projects.filter(p => p.status !== 'Completed').length;

    let totalRevenue = 0;
    let pendingPayments = 0;

    payments.forEach(p => {
      totalRevenue += Number(p.amountPaid) || 0;
      pendingPayments += Number(p.balance) || 0;
    });

    const upcomingMeetings = meetings
      .map(m => {
        const client = clients.find(u => u.id === m.clientId);
        return {
          ...m,
          clientName: client ? client.name : 'Unknown Client',
          company: client ? client.company : 'Unknown Co'
        };
      })
      .sort((a, b) => new Date(`${a.date}T${a.time}`) - new Date(`${b.date}T${b.time}`))
      .slice(0, 5);

    res.json({
      success: true,
      data: {
        totalClients,
        pendingApprovals,
        activeProjects,
        totalRevenue,
        pendingPayments,
        upcomingMeetings,
        totalMeetings: meetings.length
      }
    });
  } catch (error) {
    console.error('Admin overview error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve overview statistics.' });
  }
});

// GET /api/admin/db-status - Check live Supabase / Postgres connection status
router.get('/db-status', async (req, res) => {
  try {
    const diagnostics = await getDbDiagnostics();
    res.json(diagnostics);
  } catch (err) {
    res.json({
      success: true,
      connected: false,
      mode: 'local',
      provider: 'Local Encrypted Storage (db.json)',
      status: 'Active (Local)',
      message: err.message
    });
  }
});

// POST /api/admin/clients - Manually create new client with hashed password (auto-approved)
router.post('/clients', async (req, res) => {
  try {
    const { name, email, phone, company, password, approved = true } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'Name, email, and initial password are required.' });
    }

    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
    }

    const existing = await getUserByEmail(email);
    if (existing) {
      return res.status(400).json({ success: false, message: 'A client with this email address is already registered.' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const isApproved = Boolean(approved);
    const newClient = await insertUser({
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
      name: name.trim(),
      email: email.trim().toLowerCase(),
      phone: phone ? phone.trim() : '',
      company: company ? company.trim() : 'Independent Client',
      password: hashedPassword,
      role: 'client',
      approved: isApproved,
      approvedAt: isApproved ? new Date().toISOString() : null,
      createdAt: new Date().toISOString()
    });

    const { password: _, ...safeClient } = newClient;
    res.status(201).json({
      success: true,
      message: `Client ${newClient.name} registered successfully with encrypted password.`,
      client: safeClient
    });
  } catch (error) {
    console.error('Admin create client error:', error);
    res.status(500).json({ success: false, message: 'Failed to create client account.' });
  }
});

// PUT /api/admin/client/:id/approve - Admin approves or revokes a client account
router.put('/client/:id/approve', async (req, res) => {
  try {
    const existing = await getUserById(req.params.id);
    if (!existing || existing.role !== 'client') {
      return res.status(404).json({ success: false, message: 'Client not found.' });
    }

    const approved = req.body.approved !== undefined ? Boolean(req.body.approved) : true;
    const updated = await updateUserById(req.params.id, {
      approved,
      approvedAt: approved ? new Date().toISOString() : null
    });

    const { password, ...safeClient } = updated;
    res.json({
      success: true,
      message: approved
        ? `Client ${safeClient.name} has been approved! Their portal is now active.`
        : `Approval revoked for ${safeClient.name}.`,
      client: safeClient
    });
  } catch (error) {
    console.error('Admin approve client error:', error);
    res.status(500).json({ success: false, message: 'Failed to update client approval status.' });
  }
});

// PUT /api/admin/client/:id - Admin updates client user details (reflected on client page)
router.put('/client/:id', async (req, res) => {
  try {
    const existing = await getUserById(req.params.id);
    if (!existing || existing.role !== 'client') {
      return res.status(404).json({ success: false, message: 'Client not found.' });
    }

    const { name, email, phone, company, approved } = req.body;
    const patch = {};

    if (name !== undefined && name.trim()) patch.name = name.trim();
    if (email !== undefined && email.trim()) {
      const normalized = email.trim().toLowerCase();
      if (normalized !== existing.email.toLowerCase()) {
        const conflict = await getUserByEmail(normalized);
        if (conflict && conflict.id !== existing.id) {
          return res.status(409).json({ success: false, message: 'Another client already uses this email address.' });
        }
      }
      patch.email = normalized;
    }
    if (phone !== undefined) patch.phone = phone.trim();
    if (company !== undefined) patch.company = company.trim();
    if (approved !== undefined) {
      patch.approved = Boolean(approved);
      patch.approvedAt = patch.approved ? (existing.approvedAt || new Date().toISOString()) : null;
    }

    const updated = await updateUserById(req.params.id, patch);
    const { password, ...safeClient } = updated;

    res.json({
      success: true,
      message: `Client details for ${safeClient.name} updated and synced to their user portal.`,
      client: safeClient
    });
  } catch (error) {
    console.error('Admin update client error:', error);
    res.status(500).json({ success: false, message: 'Failed to update client details.' });
  }
});

// PUT /api/admin/client/:id/password - Admin updates/resets a client's password (hashed)
router.put('/client/:id/password', async (req, res) => {
  try {
    const { newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });
    }

    const existing = await getUserById(req.params.id);
    if (!existing || existing.role !== 'client') {
      return res.status(404).json({ success: false, message: 'Client not found.' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);
    await updateUserById(req.params.id, { password: hashedPassword });

    res.json({
      success: true,
      message: `Password for ${existing.name} updated and securely hashed.`
    });
  } catch (error) {
    console.error('Admin update password error:', error);
    res.status(500).json({ success: false, message: 'Failed to update client password.' });
  }
});

// DELETE /api/admin/client/:id - Admin deletes a client
router.delete('/client/:id', async (req, res) => {
  try {
    const existing = await getUserById(req.params.id);
    if (!existing || existing.role !== 'client') {
      return res.status(404).json({ success: false, message: 'Client not found.' });
    }

    await deleteUserById(req.params.id);
    res.json({ success: true, message: `Client ${existing.name} and associated data deleted.` });
  } catch (error) {
    console.error('Delete client error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete client.' });
  }
});

// GET /api/admin/clients - Returns list of all clients with their assigned project and payment overview
router.get('/clients', async (req, res) => {
  try {
    const [users, projects, payments, meetings, installments] = await Promise.all([
      listUsers(),
      listProjects(),
      listPayments(),
      listMeetings(),
      listInstallments()
    ]);

    const clients = users
      .filter(u => u.role === 'client')
      .map(client => {
        const { password, ...safeClient } = client;
        const project = projects.find(p => p.clientId === client.id);
        const payment = payments.find(p => p.clientId === client.id);
        const meetingsCount = meetings.filter(m => m.clientId === client.id).length;
        const clientInsts = installments.filter(i => i.clientId === client.id);

        return {
          ...safeClient,
          project: project || null,
          payment: payment || null,
          meetingsCount,
          installmentsCount: clientInsts.length
        };
      });

    res.json({ success: true, clients });
  } catch (error) {
    console.error('Admin get clients error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve client records.' });
  }
});

// GET /api/admin/client/:id
router.get('/client/:id', async (req, res) => {
  try {
    const client = await getUserById(req.params.id);
    if (!client || client.role !== 'client') {
      return res.status(404).json({ success: false, message: 'Client not found.' });
    }

    const { password, ...safeClient } = client;
    const [project, payment, meetings, installments] = await Promise.all([
      getProjectByClientId(client.id),
      getPaymentByClientId(client.id),
      listMeetings(client.id),
      listInstallments(client.id)
    ]);

    res.json({
      success: true,
      client: safeClient,
      project: project || null,
      payment: payment || null,
      meetings: meetings || [],
      installments: installments || []
    });
  } catch (error) {
    console.error('Error fetching client details:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve client details.' });
  }
});

// POST /api/admin/projects - Assign or create project for a client
router.post('/projects', async (req, res) => {
  try {
    const { clientId, name, description, status, progress } = req.body;
    if (!clientId || !name) {
      return res.status(400).json({ success: false, message: 'Client ID and Project Name are required.' });
    }

    const client = await getUserById(clientId);
    if (!client || client.role !== 'client') {
      return res.status(404).json({ success: false, message: 'Client not found.' });
    }

    const existingProj = await getProjectByClientId(clientId);
    const savedProject = await upsertProject({
      id: existingProj ? existingProj.id : `proj_${Date.now()}`,
      clientId,
      name: name.trim(),
      description: description !== undefined ? description : (existingProj ? existingProj.description : ''),
      status: status || (existingProj ? existingProj.status : 'In Progress'),
      progress: progress !== undefined ? Math.min(100, Math.max(0, Number(progress))) : (existingProj ? existingProj.progress : 0),
      milestones: existingProj ? existingProj.milestones : [],
      lastUpdated: new Date().toISOString()
    });

    res.json({ success: true, message: 'Project saved successfully.', project: savedProject });
  } catch (error) {
    console.error('Project save error:', error);
    res.status(500).json({ success: false, message: 'Failed to save project.' });
  }
});

// PUT /api/admin/projects/:id - Update project progress percentage and status
router.put('/projects/:id', async (req, res) => {
  try {
    const { name, description, status, progress } = req.body;
    const existing = await getProjectById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Project not found.' });
    }

    const patch = {};
    if (name !== undefined) patch.name = name;
    if (description !== undefined) patch.description = description;
    if (status !== undefined) patch.status = status;
    if (progress !== undefined) patch.progress = Math.min(100, Math.max(0, Number(progress)));

    const updated = await updateProjectById(req.params.id, patch);
    res.json({ success: true, message: 'Project updated successfully.', project: updated });
  } catch (error) {
    console.error('Update project error:', error);
    res.status(500).json({ success: false, message: 'Failed to update project.' });
  }
});

// POST /api/admin/projects/:id/milestones - Add milestone
router.post('/projects/:id/milestones', async (req, res) => {
  try {
    const { title, date, completed } = req.body;
    if (!title) {
      return res.status(400).json({ success: false, message: 'Milestone title is required.' });
    }

    const existing = await getProjectById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Project not found.' });
    }

    const newMilestone = {
      id: `m_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      title: title.trim(),
      date: date || new Date().toISOString().split('T')[0],
      completed: Boolean(completed)
    };

    const milestones = Array.isArray(existing.milestones) ? [...existing.milestones, newMilestone] : [newMilestone];
    const updated = await updateProjectById(req.params.id, { milestones });

    res.json({ success: true, message: 'Milestone added.', milestone: newMilestone, project: updated });
  } catch (error) {
    console.error('Add milestone error:', error);
    res.status(500).json({ success: false, message: 'Failed to add milestone.' });
  }
});

// PUT /api/admin/projects/:id/milestones/:mId - Edit or toggle milestone
router.put('/projects/:id/milestones/:mId', async (req, res) => {
  try {
    const { title, date, completed } = req.body;
    const existing = await getProjectById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Project not found.' });
    }

    const milestones = Array.isArray(existing.milestones) ? [...existing.milestones] : [];
    const milestoneIndex = milestones.findIndex(m => m.id === req.params.mId);
    if (milestoneIndex === -1) {
      return res.status(404).json({ success: false, message: 'Milestone not found.' });
    }

    if (title !== undefined) milestones[milestoneIndex].title = title;
    if (date !== undefined) milestones[milestoneIndex].date = date;
    if (completed !== undefined) milestones[milestoneIndex].completed = Boolean(completed);

    const updated = await updateProjectById(req.params.id, { milestones });
    res.json({ success: true, message: 'Milestone updated.', project: updated });
  } catch (error) {
    console.error('Update milestone error:', error);
    res.status(500).json({ success: false, message: 'Failed to update milestone.' });
  }
});

// DELETE /api/admin/projects/:id/milestones/:mId - Delete milestone
router.delete('/projects/:id/milestones/:mId', async (req, res) => {
  try {
    const existing = await getProjectById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Project not found.' });
    }

    const milestones = (existing.milestones || []).filter(m => m.id !== req.params.mId);
    const updated = await updateProjectById(req.params.id, { milestones });

    res.json({ success: true, message: 'Milestone deleted.', project: updated });
  } catch (error) {
    console.error('Delete milestone error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete milestone.' });
  }
});

// GET /api/admin/meetings - List meetings
router.get('/meetings', async (req, res) => {
  try {
    const clientId = req.query.clientId || null;
    const [meetings, users] = await Promise.all([
      listMeetings(clientId),
      listUsers()
    ]);

    const enriched = meetings.map(m => {
      const client = users.find(u => u.id === m.clientId);
      return {
        ...m,
        clientName: client ? client.name : 'Unknown',
        company: client ? client.company : 'Unknown'
      };
    });

    enriched.sort((a, b) => new Date(`${a.date}T${a.time}`) - new Date(`${b.date}T${b.time}`));

    res.json({ success: true, meetings: enriched });
  } catch (error) {
    console.error('Get meetings error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve meetings.' });
  }
});

// POST /api/admin/meetings - Upload and schedule meeting for a client
router.post('/meetings', async (req, res) => {
  try {
    const { clientId, title, date, time, meetingLink, notes } = req.body;

    if (!clientId || !title || !date || !time) {
      return res.status(400).json({ success: false, message: 'Client, Title, Date, and Time are required.' });
    }

    const client = await getUserById(clientId);
    if (!client || client.role !== 'client') {
      return res.status(404).json({ success: false, message: 'Client not found.' });
    }

    const newMeeting = await insertMeeting({
      id: `meet_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      clientId,
      title: title.trim(),
      date,
      time,
      meetingLink: meetingLink ? meetingLink.trim() : 'https://meet.google.com/ptg-consultation',
      notes: notes ? notes.trim() : '',
      status: 'Scheduled',
      createdAt: new Date().toISOString()
    });

    res.status(201).json({
      success: true,
      message: 'Meeting scheduled successfully.',
      meeting: {
        ...newMeeting,
        clientName: client.name,
        company: client.company
      }
    });
  } catch (error) {
    console.error('Schedule meeting error:', error);
    res.status(500).json({ success: false, message: 'Failed to schedule meeting.' });
  }
});

// PUT /api/admin/meetings/:id - Edit meeting
router.put('/meetings/:id', async (req, res) => {
  try {
    const { title, date, time, meetingLink, notes, clientId } = req.body;
    const existing = await getMeetingById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Meeting not found.' });
    }

    const patch = {};
    if (clientId) patch.clientId = clientId;
    if (title) patch.title = title.trim();
    if (date) patch.date = date;
    if (time) patch.time = time;
    if (meetingLink !== undefined) patch.meetingLink = meetingLink.trim();
    if (notes !== undefined) patch.notes = notes.trim();

    const updated = await updateMeetingById(req.params.id, patch);
    res.json({ success: true, message: 'Meeting updated successfully.', meeting: updated });
  } catch (error) {
    console.error('Update meeting error:', error);
    res.status(500).json({ success: false, message: 'Failed to update meeting.' });
  }
});

// DELETE /api/admin/meetings/:id - Delete meeting
router.delete('/meetings/:id', async (req, res) => {
  try {
    const deleted = await deleteMeetingById(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Meeting not found.' });
    }
    res.json({ success: true, message: 'Meeting deleted successfully.' });
  } catch (error) {
    console.error('Delete meeting error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete meeting.' });
  }
});

// POST /api/admin/payments/setup
// Set total amount, enable EMI plan, set due dates (hidden on client page unless showToClient is true)
router.post('/payments/setup', async (req, res) => {
  try {
    const { clientId, totalAmount, dueDates, showToClient = false } = req.body;

    if (!clientId || !totalAmount) {
      return res.status(400).json({ success: false, message: 'Client ID and total amount are required.' });
    }

    const total = Number(totalAmount);
    if (isNaN(total) || total <= 0) {
      return res.status(400).json({ success: false, message: 'Please provide a valid total amount.' });
    }

    const [existingPayment, project] = await Promise.all([
      getPaymentByClientId(clientId),
      getProjectByClientId(clientId)
    ]);

    const installmentAmount = Math.round(total / 3);
    const remainder = total - (installmentAmount * 2);

    const today = new Date();
    const d1 = dueDates && dueDates[0] ? dueDates[0] : new Date(today.getTime() + 7 * 86400000).toISOString().split('T')[0];
    const d2 = dueDates && dueDates[1] ? dueDates[1] : new Date(today.getTime() + 37 * 86400000).toISOString().split('T')[0];
    const d3 = dueDates && dueDates[2] ? dueDates[2] : new Date(today.getTime() + 67 * 86400000).toISOString().split('T')[0];

    const paymentId = existingPayment ? existingPayment.id : `pay_${Date.now()}`;

    const newInstallments = [
      {
        id: `inst_${Date.now()}_1`,
        paymentId,
        clientId,
        installmentNumber: 1,
        amount: installmentAmount,
        dueDate: d1,
        paidDate: null,
        status: 'Pending'
      },
      {
        id: `inst_${Date.now()}_2`,
        paymentId,
        clientId,
        installmentNumber: 2,
        amount: installmentAmount,
        dueDate: d2,
        paidDate: null,
        status: 'Pending'
      },
      {
        id: `inst_${Date.now()}_3`,
        paymentId,
        clientId,
        installmentNumber: 3,
        amount: remainder,
        dueDate: d3,
        paidDate: null,
        status: 'Pending'
      }
    ];

    const savedPayment = await upsertPayment({
      id: paymentId,
      clientId,
      projectId: project ? project.id : null,
      totalAmount: total,
      amountPaid: 0,
      balance: total,
      emiEnabled: true,
      showToClient: Boolean(showToClient),
      createdAt: existingPayment ? existingPayment.createdAt : new Date().toISOString(),
      history: []
    });

    const savedInstallments = await replaceClientInstallments(clientId, newInstallments);

    res.json({
      success: true,
      message: 'Milestone EMI schedule configured successfully.',
      payment: savedPayment,
      installments: savedInstallments
    });
  } catch (error) {
    console.error('Setup payments error:', error);
    res.status(500).json({ success: false, message: 'Failed to configure payment plan.' });
  }
});

// PUT /api/admin/payments/:clientId/visibility - Toggle whether EMI details appear on client portal
router.put('/payments/:clientId/visibility', async (req, res) => {
  try {
    const existing = await getPaymentByClientId(req.params.clientId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Configure a payment plan for this client first.' });
    }

    const showToClient = Boolean(req.body.showToClient);
    const updated = await upsertPayment({
      ...existing,
      showToClient
    });

    res.json({
      success: true,
      message: showToClient
        ? 'EMI & payment details are now visible on this client portal.'
        : 'EMI & payment details are hidden from this client portal.',
      payment: updated
    });
  } catch (error) {
    console.error('Toggle payment visibility error:', error);
    res.status(500).json({ success: false, message: 'Failed to update client payment visibility.' });
  }
});

// PUT /api/admin/installments/:id/status
router.put('/installments/:id/status', async (req, res) => {
  try {
    const { status, paidDate } = req.body;
    if (!['Paid', 'Pending', 'Overdue'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Status must be Paid, Pending, or Overdue.' });
    }

    const existingInst = await getInstallmentById(req.params.id);
    if (!existingInst) {
      return res.status(404).json({ success: false, message: 'Installment not found.' });
    }

    const prevStatus = existingInst.status;
    const nextPaidDate = status === 'Paid' ? (paidDate || new Date().toISOString().split('T')[0]) : null;
    const updatedInst = await updateInstallmentById(req.params.id, { status, paidDate: nextPaidDate });

    const [clientInstallments, existingPayment] = await Promise.all([
      listInstallments(existingInst.clientId),
      getPaymentByClientId(existingInst.clientId)
    ]);

    const paidSum = clientInstallments
      .filter(i => i.status === 'Paid')
      .reduce((acc, curr) => acc + Number(curr.amount || 0), 0);

    let updatedPayment = null;
    if (existingPayment) {
      const history = Array.isArray(existingPayment.history) ? [...existingPayment.history] : [];
      if (status === 'Paid' && prevStatus !== 'Paid') {
        history.push({
          id: `tx_${Date.now()}`,
          date: nextPaidDate,
          amount: existingInst.amount,
          method: 'Admin Verification / Portal Receipt',
          status: 'Completed',
          receiptNo: `PTG-EMI-${existingInst.installmentNumber}-${Date.now().toString().slice(-4)}`
        });
      }

      updatedPayment = await upsertPayment({
        ...existingPayment,
        amountPaid: paidSum,
        balance: Math.max(0, Number(existingPayment.totalAmount) - paidSum),
        history
      });
    }

    res.json({
      success: true,
      message: `Installment #${existingInst.installmentNumber} marked as ${status}.`,
      installment: updatedInst,
      payment: updatedPayment
    });
  } catch (error) {
    console.error('Update installment error:', error);
    res.status(500).json({ success: false, message: 'Failed to update installment.' });
  }
});

// POST /api/admin/send-payment-due-email - Dispatch branded payment due reminder with dynamic anti-spam subject
router.post('/send-payment-due-email', async (req, res) => {
  try {
    const { clientId, installmentId, customNote } = req.body;
    if (!clientId) {
      return res.status(400).json({ success: false, message: 'Client ID is required.' });
    }

    const client = await getUserById(clientId);
    if (!client || client.role !== 'client') {
      return res.status(404).json({ success: false, message: 'Client not found.' });
    }

    const [project, payment, clientInstallments] = await Promise.all([
      getProjectByClientId(client.id),
      getPaymentByClientId(client.id),
      listInstallments(client.id)
    ]);

    let targetInstallment = null;
    if (installmentId) {
      targetInstallment = clientInstallments.find(i => i.id === installmentId);
    }
    if (!targetInstallment) {
      targetInstallment =
        clientInstallments.find(i => i.status === 'Overdue') ||
        clientInstallments.find(i => i.status === 'Pending') ||
        clientInstallments[0];
    }

    const amount = targetInstallment ? targetInstallment.amount : (payment ? payment.balance : 0);
    const installmentNumber = targetInstallment ? targetInstallment.installmentNumber : 1;
    const dueDate = targetInstallment ? targetInstallment.dueDate : new Date().toISOString().split('T')[0];
    const status = targetInstallment ? targetInstallment.status : 'Pending';

    const emailResult = await sendPaymentDueReminder({
      clientEmail: client.email,
      clientName: client.name,
      company: client.company,
      projectName: project ? project.name : 'Digital Initiative',
      installmentNumber,
      amount,
      dueDate,
      status,
      totalAmount: payment ? payment.totalAmount : amount,
      amountPaid: payment ? payment.amountPaid : 0,
      balance: payment ? payment.balance : amount,
      portalUrl: `${req.protocol}://${req.get('host')}/login`,
      customNote
    });

    if (payment) {
      const history = Array.isArray(payment.history) ? [...payment.history] : [];
      history.push({
        id: `notice_${Date.now()}`,
        date: new Date().toISOString().split('T')[0],
        amount,
        method: 'Email Notice Sent (pgtpaverasa3@gmail.com)',
        status: 'Notice Dispatched',
        receiptNo: emailResult.refId
      });
      await upsertPayment({ ...payment, history });
    }

    res.json({
      success: true,
      message: `Due payment reminder sent to ${client.email} with Ref #${emailResult.refId}!`,
      subject: emailResult.subject,
      refId: emailResult.refId,
      recipient: client.email
    });
  } catch (error) {
    console.error('Send payment due email error:', error);
    res.status(500).json({
      success: false,
      message: `Failed to dispatch email: ${error.message}`
    });
  }
});

module.exports = router;
