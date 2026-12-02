const express = require('express');
const router = express.Router();
const {
  getUserById,
  updateUserById,
  getProjectByClientId,
  listMeetings,
  getPaymentByClientId,
  listInstallments
} = require('../db');
const { authenticateToken, requireClient } = require('../middleware/auth');

// Apply authentication & client role check to all client endpoints
router.use(authenticateToken, requireClient);

// GET /api/client/dashboard
// Returns ONLY admin-approved details. Unapproved accounts see zero project/EMI/meeting data.
// EMI/Payment details remain hidden unless Admin explicitly sets showToClient = true.
router.get('/dashboard', async (req, res) => {
  try {
    const clientId = req.user.id;
    const user = await getUserById(clientId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Client profile not found.' });
    }

    const { password, ...clientProfile } = user;
    const isApproved = Boolean(user.approved);

    if (!isApproved) {
      return res.json({
        success: true,
        data: {
          approved: false,
          profile: clientProfile,
          project: null,
          meetings: [],
          payment: null,
          installments: []
        }
      });
    }

    const [project, rawMeetings, rawPayment, rawInstallments] = await Promise.all([
      getProjectByClientId(clientId),
      listMeetings(clientId),
      getPaymentByClientId(clientId),
      listInstallments(clientId)
    ]);

    const meetings = (rawMeetings || []).sort(
      (a, b) => new Date(`${a.date}T${a.time}`) - new Date(`${b.date}T${b.time}`)
    );

    // Only include EMI / Payment details if Admin explicitly enabled visibility for this client
    const showPaymentsToClient = Boolean(rawPayment && rawPayment.showToClient === true);
    const payment = showPaymentsToClient ? rawPayment : null;
    const installments = showPaymentsToClient ? (rawInstallments || []) : [];

    res.json({
      success: true,
      data: {
        approved: true,
        profile: clientProfile,
        project: project || null,
        meetings,
        payment,
        installments
      }
    });
  } catch (error) {
    console.error('Error fetching client dashboard:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve client dashboard.' });
  }
});

// PUT /api/client/profile
// Updates client contact info
router.put('/profile', async (req, res) => {
  try {
    const clientId = req.user.id;
    const { name, phone, company } = req.body;

    const existing = await getUserById(clientId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Client not found.' });
    }

    const patch = {};
    if (name !== undefined && name.trim()) patch.name = name.trim();
    if (phone !== undefined) patch.phone = phone.trim();
    if (company !== undefined && company.trim()) patch.company = company.trim();

    const updated = await updateUserById(clientId, patch);
    const { password, ...safeUser } = updated;

    res.json({
      success: true,
      message: 'Profile updated successfully!',
      user: safeUser
    });
  } catch (error) {
    console.error('Error updating profile:', error);
    res.status(500).json({ success: false, message: 'Failed to update profile.' });
  }
});

module.exports = router;
