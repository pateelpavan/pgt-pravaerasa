const http = require('http');

async function runTests() {
  console.log('--- Starting Paverasa Tech Growth (PTG) End-to-End Validation ---');

  require('dotenv').config();
  const app = require('express')();
  const cors = require('cors');
  app.use(cors());
  app.use(require('express').json());
  app.use('/api/auth', require('./server/routes/auth'));
  app.use('/api/client', require('./server/routes/client'));
  app.use('/api/admin', require('./server/routes/admin'));
  app.use('/api/contact', require('./server/routes/contact'));
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  const server = app.listen(5099, '127.0.0.1', async () => {
    console.log('Test server running on port 5099');
    let createdClientId = null;
    let adminToken = null;

    try {
      // 1. Health check
      console.log('\n[1] Checking Health Check Endpoint...');
      const healthRes = await fetch('http://127.0.0.1:5099/api/health');
      const healthData = await healthRes.json();
      console.log('✓ Health status:', healthData.status);

      // 2. Hidden Admin Login Test
      console.log('\n[2] Testing Hidden Admin Login (PAVERASAPVTLTD)...');
      const adminLoginRes = await fetch('http://127.0.0.1:5099/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'PAVERASAPVTLTD',
          password: 'Paverasa@@.PVTLTD'
        })
      });
      const adminLoginData = await adminLoginRes.json();
      if (!adminLoginData.success || adminLoginData.user.role !== 'admin') {
        throw new Error('Admin login verification failed: ' + JSON.stringify(adminLoginData));
      }
      console.log('✓ Hidden Admin Login passed! Role:', adminLoginData.user.role);
      adminToken = adminLoginData.token;

      // 3. DB Diagnostics Check
      console.log('\n[3] Testing Admin DB Diagnostics...');
      const dbRes = await fetch('http://127.0.0.1:5099/api/admin/db-status', {
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      const dbData = await dbRes.json();
      console.log('✓ DB Status:', dbData.provider, '| Connected:', dbData.connected);

      // 4. Client Registration Test (should start unapproved with ZERO project/EMI)
      console.log('\n[4] Testing Client Registration (unapproved, zero EMI/project)...');
      const testEmail = `test.client.${Date.now()}@nexustech.io`;
      const regRes = await fetch('http://127.0.0.1:5099/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Sarah Connor',
          email: testEmail,
          phone: '+91 9876543210',
          company: 'Nexus Tech Robotics',
          password: 'Password@123',
          confirmPassword: 'Password@123'
        })
      });
      const regData = await regRes.json();
      if (!regData.success || regData.user.approved !== false) {
        throw new Error('Client registration failed or auto-approved unexpectedly: ' + JSON.stringify(regData));
      }
      createdClientId = regData.user.id;
      const clientToken = regData.token;
      console.log('✓ Client registered unapproved:', regData.user.email);

      // 5. Client Dashboard Access BEFORE Approval -> must hide all project/EMI/meetings
      console.log('\n[5] Verifying Client Dashboard BEFORE Admin Approval...');
      const unapprovedDashRes = await fetch('http://127.0.0.1:5099/api/client/dashboard', {
        headers: { Authorization: `Bearer ${clientToken}` }
      });
      const unapprovedDash = await unapprovedDashRes.json();
      if (unapprovedDash.data.approved !== false || unapprovedDash.data.project !== null || unapprovedDash.data.payment !== null || unapprovedDash.data.installments.length !== 0) {
        throw new Error('Unapproved client exposed restricted data: ' + JSON.stringify(unapprovedDash));
      }
      console.log('✓ Unapproved client sees zero project/EMI/meeting data.');

      // 6. Security Check: Client attempting to access Admin Endpoint must be FORBIDDEN
      console.log('\n[6] Testing RBAC Security...');
      const forbiddenRes = await fetch('http://127.0.0.1:5099/api/admin/overview', {
        headers: { Authorization: `Bearer ${clientToken}` }
      });
      if (forbiddenRes.status !== 403) {
        throw new Error(`Security breach: Client received status ${forbiddenRes.status}`);
      }
      console.log('✓ RBAC Security Passed! Client blocked with 403.');

      // 7. Admin Approves & Updates Client Details
      console.log('\n[7] Testing Admin Approval & User Details Update...');
      const approveRes = await fetch(`http://127.0.0.1:5099/api/admin/client/${createdClientId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          name: 'Sarah Connor (Verified)',
          company: 'Nexus Robotics India',
          approved: true
        })
      });
      const approveData = await approveRes.json();
      if (!approveData.success || !approveData.client.approved) {
        throw new Error('Admin approval failed: ' + JSON.stringify(approveData));
      }
      console.log('✓ Admin approved & updated client:', approveData.client.name);

      // 8. Admin Assigns Project & EMI (hidden by default)
      console.log('\n[8] Testing Project Update + Hidden EMI setup...');
      await fetch('http://127.0.0.1:5099/api/admin/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          clientId: createdClientId,
          name: 'AI Vision Core',
          description: 'Custom enterprise portal.',
          status: 'In Progress',
          progress: 35
        })
      });
      await fetch('http://127.0.0.1:5099/api/admin/payments/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          clientId: createdClientId,
          totalAmount: 90000,
          showToClient: false
        })
      });

      // 9. Verify Client Dashboard sees updated profile & project, but NO EMI details!
      const approvedDashRes = await fetch('http://127.0.0.1:5099/api/client/dashboard', {
        headers: { Authorization: `Bearer ${clientToken}` }
      });
      const approvedDash = await approvedDashRes.json();
      if (
        !approvedDash.data.approved ||
        approvedDash.data.profile.name !== 'Sarah Connor (Verified)' ||
        approvedDash.data.project?.name !== 'AI Vision Core' ||
        approvedDash.data.payment !== null ||
        approvedDash.data.installments.length !== 0
      ) {
        throw new Error('Approved dashboard verification failed: ' + JSON.stringify(approvedDash));
      }
      console.log('✓ Approved client sees updated details & project, and EMI remains HIDDEN!');

      console.log('\n======================================================');
      console.log('🎉 ALL END-TO-END APPROVAL & PRIVACY TESTS PASSED!');
      console.log('======================================================\n');
    } catch (err) {
      console.error('\n❌ Test Failure:', err);
      process.exitCode = 1;
    } finally {
      if (createdClientId && adminToken) {
        await fetch(`http://127.0.0.1:5099/api/admin/client/${createdClientId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${adminToken}` }
        }).catch(() => {});
      }
      server.close();
      process.exit(process.exitCode || 0);
    }
  });
}

runTests();
