import express from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import nodemailer from 'nodemailer';
import { User } from '@prisma/client';
import { z } from 'zod';
import { invalidateCache } from '../middleware/cache';
import { authenticateToken, isAdmin, SignedInUser } from '../middleware/auth';
import { allowAddress, allowAttempt, clearAttempts, takeBackAddress, TOO_MANY } from '../middleware/limit';
import { mails } from '../services/numbers';
import { prisma } from '../lib/prisma';
import { signToken } from '../lib/token';
import { fromWebsite, visitorOf } from '../lib/visitor';
import { holdsRole, PartnerRole, PARTNER_ROLES } from '../services/ownership';
import { openPartnerWork, openWork } from '../services/openWork';
import { pendingOf, PRIVATE } from '../services/shopRules';
import { verifyGoogleToken, upsertGoogleUser } from '../services/googleAuthService';
import { handOver } from '../services/shopReview';
import { deleteMultipleCloudflareImages, handleImageReplacement } from '../utils/cloudflareImages';

const router = express.Router();

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.MY_EMAIL,
    pass: process.env.MY_PASSWORD,
  },
});

const generateOTP = () => crypto.randomInt(10000, 100000).toString(); // 5 digit

/** What a sign-in answers. The user row itself also holds the password hash and the code. */
const publicUser = (u: User) => ({
  id: u.id,
  email: u.email,
  fullName: u.fullName,
  firstName: u.firstName,
  lastName: u.lastName,
  phone: u.phone,
  address: u.address,
  avatarUrl: u.avatarUrl,
  role: u.role,
});

const ownProfile = (u: User) => ({
  ...publicUser(u),
  aadhaarNumber: u.aadhaarNumber,
  panNumber: u.panNumber,
  isVerified: u.isVerified,
  createdAt: u.createdAt,
});

// A code has only 90,000 values, so guesses are counted per account.
const mayGuessCode = async (req: express.Request, email: string) => (await allowAddress(req, 'code')) && (await allowAttempt(`code:${email}`, 8, 15)) && allowAttempt(`code-day:${email}`, 20, 24 * 60);
const codeAccepted = async (req: express.Request, email: string) => {
  await takeBackAddress(req, 'code');
  await clearAttempts(`code:${email}`);
  await clearAttempts(`code-day:${email}`);
};
const maySendCode = (email: string) => allowAttempt(`send:${email}`, 5, 15);

/** People choose their own names, and these mails go out under ours. */
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Compared when there is no account, so that the answer takes as long as with one.
const NO_ACCOUNT = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email("Invalid email format"),
  password: z.string().trim().min(6, "Password must be at least 6 characters"),
  fullName: z.string().trim().min(1, "Full name is required").optional().or(z.literal('')),
});

const verifySchema = z.object({
  email: z.string().trim().toLowerCase().email("Invalid email format"),
  otp: z.string().trim().length(5, "OTP must be exactly 5 digits"),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Invalid email format"),
  password: z.string().min(1, "Password is required"),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email("Invalid email format"),
});

const resetPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email("Invalid email format"),
  otp: z.string().trim().length(5, "OTP must be exactly 5 digits"),
  password: z.string().trim().min(6, "Password must be at least 6 characters"),
});

router.post('/register', async (req, res) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    const { email, password, fullName } = parsed.data;
    if (!(await allowAddress(req, 'signup'))) return res.status(429).json({ error: TOO_MANY });
    
    // Check if user already exists
    let user = await prisma.user.findUnique({ where: { email } });
    
    if (user && user.isVerified) {
      return res.status(400).json({ error: 'User with this email already exists and is verified.' });
    }
    if (!(await maySendCode(email))) return res.status(429).json({ error: TOO_MANY });

    const hashedPassword = await bcrypt.hash(password, 10);
    const otp = generateOTP();
    const otpExpiresAt = new Date(Date.now() + 120 * 1000); // 120 seconds

    if (user) {
      // Update unverified user
      user = await prisma.user.update({
        where: { email },
        data: {
          password: hashedPassword,
          fullName,
          otp,
          otpExpiresAt,
        },
      });
    } else {
      // Create new user
      user = await prisma.user.create({
        data: {
          email,
          password: hashedPassword,
          fullName,
          otp,
          otpExpiresAt,
        },
      });
    }

    // Professional HTML Email Template
    const emailHtml = `
      <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f9f9f9; border-radius: 10px; border: 1px solid #e0e0e0;">
        <div style="text-align: center; margin-bottom: 30px;">
          <h1 style="color: #2563eb; margin: 0; font-size: 28px; font-weight: 800;">CityLinks</h1>
          <p style="color: #64748b; font-size: 14px; margin-top: 5px;">Your digital connection to the city</p>
        </div>
        
        <div style="background-color: #ffffff; padding: 30px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
          <h2 style="color: #1e293b; font-size: 20px; margin-top: 0;">Verify your email address</h2>
          <p style="color: #475569; font-size: 16px; line-height: 1.5;">Hello,</p>
          <p style="color: #475569; font-size: 16px; line-height: 1.5;">Please use the verification code below to complete your sign-up process. This code is valid for <strong>120 seconds</strong>.</p>
          
          <div style="text-align: center; margin: 30px 0;">
            <div style="display: inline-block; padding: 15px 30px; background: linear-gradient(135deg, #2563eb, #3b82f6); border-radius: 8px; box-shadow: 0 4px 15px rgba(37, 99, 235, 0.2);">
              <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #ffffff;">${otp}</span>
            </div>
          </div>
          
          <p style="color: #475569; font-size: 14px; line-height: 1.5; text-align: center;">If you didn't request this code, you can safely ignore this email.</p>
        </div>
        
        <div style="text-align: center; margin-top: 20px; color: #94a3b8; font-size: 12px;">
          <p>&copy; ${new Date().getFullYear()} CityLinks. All rights reserved.</p>
        </div>
      </div>
    `;

    // Send email using real Gmail SMTP in the background
    transporter.sendMail({
      from: `"CityLinks" <${process.env.MY_EMAIL}>`,
      to: email,
      subject: 'Your CityLinks Verification Code',
      text: `Your verification code is: ${otp}. It will expire in 120 seconds.`,
      html: emailHtml,
    }).then(() => {
      mails.inc({ result: 'sent' });
      console.log('Email successfully sent');
    }).catch((mailErr: any) => {
      mails.inc({ result: 'failed' });
      console.error("Mail error:", mailErr);
    });

    // Automatically expire the OTP in the database after 120 seconds
    setTimeout(async () => {
      try {
        const checkUser = await prisma.user.findUnique({ where: { email } });
        // Only clear if the user hasn't generated a new one or hasn't verified
        if (checkUser && !checkUser.isVerified && checkUser.otp === otp) {
          await prisma.user.update({
            where: { email },
            data: { otp: null, otpExpiresAt: null },
          });
          console.log('OTP automatically expired and removed');
        }
      } catch (e) {
        console.error("Failed to auto-expire OTP", e);
      }
    }, 120 * 1000);

    res.json({ message: 'OTP sent to email', email });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

// Route for Resend OTP
router.post('/resend-otp', async (req, res) => {
  try {
    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    const { email } = parsed.data;

    if (!(await allowAddress(req, 'send')) || !(await maySendCode(email))) return res.status(429).json({ error: TOO_MANY });
    const user = await prisma.user.findUnique({ where: { email } });
    // The same answer as below, so that nobody can find out who has an account.
    if (!user || user.isVerified) return res.json({ message: 'New OTP sent to email', email });

    const otp = generateOTP();
    const otpExpiresAt = new Date(Date.now() + 120 * 1000); // 120 seconds

    await prisma.user.update({
      where: { email },
      data: { otp, otpExpiresAt },
    });

    const emailHtml = `
      <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f9f9f9; border-radius: 10px; border: 1px solid #e0e0e0;">
        <div style="text-align: center; margin-bottom: 30px;">
          <h1 style="color: #2563eb; margin: 0; font-size: 28px; font-weight: 800;">CityLinks</h1>
          <p style="color: #64748b; font-size: 14px; margin-top: 5px;">Your digital connection to the city</p>
        </div>
        <div style="background-color: #ffffff; padding: 30px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
          <h2 style="color: #1e293b; font-size: 20px; margin-top: 0;">New Verification Code</h2>
          <p style="color: #475569; font-size: 16px; line-height: 1.5;">Hello,</p>
          <p style="color: #475569; font-size: 16px; line-height: 1.5;">You requested a new verification code. This code is valid for <strong>120 seconds</strong>.</p>
          <div style="text-align: center; margin: 30px 0;">
            <div style="display: inline-block; padding: 15px 30px; background: linear-gradient(135deg, #2563eb, #3b82f6); border-radius: 8px; box-shadow: 0 4px 15px rgba(37, 99, 235, 0.2);">
              <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #ffffff;">${otp}</span>
            </div>
          </div>
        </div>
      </div>
    `;

    transporter.sendMail({
      from: `"CityLinks" <${process.env.MY_EMAIL}>`,
      to: email,
      subject: 'Your New CityLinks Verification Code',
      text: `Your new verification code is: ${otp}. It will expire in 120 seconds.`,
      html: emailHtml,
    }).then(() => {
      mails.inc({ result: 'sent' });
      console.log('Resend email successfully sent');
    }).catch((mailErr: any) => {
      mails.inc({ result: 'failed' });
      console.error("Resend Mail error:", mailErr);
    });

    setTimeout(async () => {
      try {
        const checkUser = await prisma.user.findUnique({ where: { email } });
        if (checkUser && !checkUser.isVerified && checkUser.otp === otp) {
          await prisma.user.update({
            where: { email },
            data: { otp: null, otpExpiresAt: null },
          });
          console.log('Resend OTP expired and removed');
        }
      } catch (e) {
        console.error("Failed to auto-expire resend OTP", e);
      }
    }, 120 * 1000);

    res.json({ message: 'New OTP sent to email', email });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

router.post('/verify-otp', async (req, res) => {
  try {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    const { email, otp } = parsed.data;
    if (!(await mayGuessCode(req, email))) return res.status(429).json({ error: TOO_MANY });
    
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || user.isVerified || user.otp !== otp) return res.status(400).json({ error: 'Invalid OTP' });
    if (!user.otpExpiresAt || user.otpExpiresAt < new Date()) {
      return res.status(400).json({ error: 'OTP expired' });
    }

    await codeAccepted(req, email);
    await prisma.user.update({
      where: { email },
      data: { isVerified: true, otp: null, otpExpiresAt: null },
    });
    const owner = await handOver(user);

    // Check if user has already completed profile setup
    const isProfileComplete = Boolean(user.firstName || user.phone);

    const token = signToken(user.id, fromWebsite(req));
    res.json({ 
      message: 'Verification successful', 
      token, 
      isProfileComplete,
      user: publicUser(owner),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

// Route for User Login
router.post('/login', async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    const { email, password } = parsed.data;
    const attempt = `login:${email}:${visitorOf(req)}`;
    if (!(await allowAddress(req, 'login')) || !(await allowAttempt(attempt, 10, 15))) return res.status(429).json({ error: TOO_MANY });

    const user = await prisma.user.findUnique({ where: { email } });
    const isMatch = await bcrypt.compare(password, user?.password ?? NO_ACCOUNT);
    if (!user || !isMatch) {
      return res.status(401).json({ error: 'Your email or password is wrong' });
    }

    await clearAttempts(attempt);
    await takeBackAddress(req, 'login');

    if (!user.isVerified) {
      return res.status(403).json({ 
        error: 'Please verify your email before logging in.',
        isVerified: false,
        email: user.email
      });
    }

    const isProfileComplete = Boolean(user.firstName || user.phone);

    const token = signToken(user.id, fromWebsite(req));
    res.json({
      message: 'Login successful',
      token,
      isProfileComplete,
      user: publicUser(await handOver(user)),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

const getGoogleCallbackUrl = (req: any): string => {
  const host = (req.get('host') || '').toLowerCase();

  // If request came through production domain connect.linkbek.com, strictly use HTTPS callback:
  if (host.includes('connect.linkbek.com')) {
    return 'https://connect.linkbek.com/api/auth/google/callback';
  }

  // If explicitly configured in .env and not an old invalid nip.io URI:
  if (process.env.GOOGLE_CALLBACK_URL && !process.env.GOOGLE_CALLBACK_URL.includes('nip.io')) {
    // If running locally, don't use the live production callback URL
    if (!host.includes('connect.linkbek.com') && process.env.GOOGLE_CALLBACK_URL.includes('connect.linkbek.com')) {
      const forwardedProto = req.headers['x-forwarded-proto'];
      const protocol = forwardedProto ? String(forwardedProto).split(',')[0].trim() : req.protocol;
      return `${protocol}://${req.get('host')}/api/auth/google/callback`;
    }
    return process.env.GOOGLE_CALLBACK_URL;
  }

  const forwardedProto = req.headers['x-forwarded-proto'];
  const protocol = forwardedProto ? String(forwardedProto).split(',')[0].trim() : req.protocol;
  return `${protocol}://${req.get('host')}/api/auth/google/callback`;
};

/**
 * Where a Google sign-in may return to. The address receives the session, so only the app itself
 * and the addresses in APP_RETURN_URLS (website origins, exp:// for development) are accepted.
 */
const returnUrl = (value: unknown): string | null => {
  const url = String(value || 'citylinksapp://oauthredirect');
  // It is written into a page further down: letters that could end a string or tag are out.
  if (!/^[a-z][a-z0-9+.-]*:\/\/[A-Za-z0-9:/._~%-]*$/i.test(url)) return null;
  if (url.startsWith('citylinksapp://')) return url;
  const allowed = (process.env.APP_RETURN_URLS || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (/^https?:/i.test(url)) {
    const origin = URL.canParse(url) ? new URL(url).origin : null;
    return allowed.some((a) => URL.canParse(a) && new URL(a).origin === origin) ? url : null;
  }
  return allowed.some((a) => !/^https?:/i.test(a) && url.startsWith(a)) ? url : null;
};

// 1. GET /api/auth/google/start - Initiates Google OAuth
router.get('/google/start', async (req, res) => {
  const clientRedirectUri = returnUrl(req.query.redirect_uri);
  if (!clientRedirectUri) {
    return res.status(400).send('This return address is not allowed.');
  }
  const googleClientId = process.env.GOOGLE_CLIENT_ID;
  if (!googleClientId) {
    return res.status(503).send('Google sign-in is not set up.');
  }

  const state = Buffer.from(JSON.stringify({ redirect_uri: clientRedirectUri, created: Date.now() })).toString('base64url');
  return res.redirect(
    `https://accounts.google.com/o/oauth2/v2/auth?` +
    `client_id=${encodeURIComponent(googleClientId)}&` +
    `redirect_uri=${encodeURIComponent(getGoogleCallbackUrl(req))}&` +
    `response_type=code&` +
    `scope=${encodeURIComponent('openid email profile')}&` +
    `prompt=select_account&` +
    `state=${encodeURIComponent(state)}`
  );
});

// 2. GET /api/auth/google/callback - Handles Google OAuth authorization code redirect
router.get('/google/callback', async (req, res) => {
  try {
    const { code, state, error } = req.query;
    let requested: unknown;
    try {
      requested = JSON.parse(Buffer.from(String(state || ''), 'base64url').toString('utf8')).redirect_uri;
    } catch (e) {}
    // The state comes back through the browser, so the address is checked again.
    const clientRedirectUri = returnUrl(requested);
    if (!clientRedirectUri) {
      return res.status(400).send('This return address is not allowed.');
    }

    if (error) {
      return res.redirect(`${clientRedirectUri}?error=${encodeURIComponent(String(error))}`);
    }

    if (!code || typeof code !== 'string') {
      return res.redirect(`${clientRedirectUri}?error=${encodeURIComponent('Missing authorization code from Google')}`);
    }

    const serverCallback = getGoogleCallbackUrl(req);

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID || '',
        client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
        redirect_uri: serverCallback,
        grant_type: 'authorization_code',
      }),
    });

    if (!tokenRes.ok) {
      const errData = await tokenRes.text();
      console.error('Google token exchange error:', errData);
      return res.redirect(`${clientRedirectUri}?error=${encodeURIComponent('Failed to exchange Google token')}`);
    }

    const tokens = (await tokenRes.json()) as any;
    const verified = await verifyGoogleToken(tokens.id_token, tokens.access_token);

    if (!verified) {
      return res.redirect(`${clientRedirectUri}?error=${encodeURIComponent('Google user verification failed')}`);
    }

    const { user, token, isProfileComplete } = await upsertGoogleUser(verified, /^https?:/i.test(clientRedirectUri));

    const redirectUrl = `${clientRedirectUri}?token=${encodeURIComponent(token)}&user=${encodeURIComponent(JSON.stringify(publicUser(user)))}&isProfileComplete=${isProfileComplete}`;

    // Return HTML bridge to automatically switch from in-app browser back to CityLinks mobile app
    return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
  <title>Signed In - Returning to CityLinks</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 24px;
      text-align: center;
    }
    .card {
      background: #ffffff;
      border-radius: 24px;
      padding: 36px 24px;
      max-width: 380px;
      width: 100%;
      box-shadow: 0 10px 25px rgba(0,0,0,0.06);
      border: 1px solid #e2e8f0;
    }
    .icon {
      width: 56px;
      height: 56px;
      border-radius: 28px;
      background: #eff6ff;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 16px;
      color: #2563eb;
      font-size: 26px;
      font-weight: bold;
    }
    h2 { font-size: 20px; font-weight: 700; color: #0f172a; margin-bottom: 8px; }
    p { font-size: 14px; color: #64748b; line-height: 1.5; margin-bottom: 24px; }
    .btn {
      display: block;
      width: 100%;
      padding: 14px 20px;
      background: #2563eb;
      color: #ffffff;
      font-weight: 700;
      font-size: 15px;
      border-radius: 14px;
      text-decoration: none;
      box-shadow: 0 4px 12px rgba(37,99,235,0.25);
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">✓</div>
    <h2>Authentication Verified!</h2>
    <p>Returning to your CityLinks app automatically...</p>
    <a id="openAppBtn" href="${redirectUrl}" class="btn">Tap to Open CityLinks App</a>
  </div>
  <script>
    var target = ${JSON.stringify(redirectUrl)};
    // Immediate auto-navigation
    window.location.href = target;
    setTimeout(function() {
      window.location.replace(target);
    }, 150);
    setTimeout(function() {
      var btn = document.getElementById('openAppBtn');
      if (btn) btn.click();
    }, 350);
  </script>
</body>
</html>`);
  } catch (err: any) {
    console.error('Google callback error:', err);
    return res.redirect(`citylinksapp://auth?error=${encodeURIComponent('Google sign-in did not work. Please try again.')}`);
  }
});

// 3. POST /api/auth/google - Authenticate using verified Google token (Strict Security)
router.post('/google', async (req, res) => {
  try {
    const { idToken, accessToken } = req.body;

    if (!idToken && !accessToken) {
      return res.status(401).json({
        error: 'Authentication failed: Google token is required.',
      });
    }

    // Every try asks Google.
    if (!(await allowAddress(req, 'login'))) return res.status(429).json({ error: TOO_MANY });
    const verified = await verifyGoogleToken(idToken, accessToken);
    if (!verified) {
      return res.status(401).json({ error: 'Invalid, expired, or unverified Google token.' });
    }
    await takeBackAddress(req, 'login');

    const { user, token, isProfileComplete } = await upsertGoogleUser(verified, fromWebsite(req));

    return res.json({
      message: 'Google authentication successful',
      token,
      isProfileComplete,
      user: publicUser(user),
    });
  } catch (err: any) {
    console.error('Google OAuth error:', err);
    return res.status(500).json({ error: err.message || 'Google authentication failed' });
  }
});


// Route for Forgot Password - sends a code only if the account exists, and answers the same either way
router.post('/forgot-password', async (req, res) => {
  try {
    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    const { email } = parsed.data;

    if (!(await allowAddress(req, 'send')) || !(await maySendCode(email))) return res.status(429).json({ error: TOO_MANY });

    const user = await prisma.user.findUnique({ where: { email } });
    // The same answer as below, so that nobody can find out who has an account.
    if (!user) return res.json({ message: 'Password reset code sent to your email', email });

    const otp = generateOTP();
    const otpExpiresAt = new Date(Date.now() + 120 * 1000); // 120 seconds

    await prisma.user.update({
      where: { email },
      data: { otp, otpExpiresAt },
    });

    const emailHtml = `
      <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f9f9f9; border-radius: 10px; border: 1px solid #e0e0e0;">
        <div style="text-align: center; margin-bottom: 30px;">
          <h1 style="color: #2563eb; margin: 0; font-size: 28px; font-weight: 800;">CityLinks</h1>
          <p style="color: #64748b; font-size: 14px; margin-top: 5px;">Password Reset Request</p>
        </div>
        <div style="background-color: #ffffff; padding: 30px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
          <h2 style="color: #1e293b; font-size: 20px; margin-top: 0;">Reset Your Password</h2>
          <p style="color: #475569; font-size: 16px; line-height: 1.5;">Hello ${escapeHtml(user.fullName || '')},</p>
          <p style="color: #475569; font-size: 16px; line-height: 1.5;">We received a request to reset your password. Use the verification code below to proceed. This code is valid for <strong>120 seconds</strong>.</p>
          <div style="text-align: center; margin: 30px 0;">
            <div style="display: inline-block; padding: 15px 30px; background: linear-gradient(135deg, #2563eb, #3b82f6); border-radius: 8px; box-shadow: 0 4px 15px rgba(37, 99, 235, 0.2);">
              <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #ffffff;">${otp}</span>
            </div>
          </div>
          <p style="color: #475569; font-size: 14px; line-height: 1.5; text-align: center;">If you didn't request a password reset, you can safely ignore this email.</p>
        </div>
        <div style="text-align: center; margin-top: 20px; color: #94a3b8; font-size: 12px;">
          <p>&copy; ${new Date().getFullYear()} CityLinks. All rights reserved.</p>
        </div>
      </div>
    `;

    transporter.sendMail({
      from: `"CityLinks" <${process.env.MY_EMAIL}>`,
      to: email,
      subject: 'Your CityLinks Password Reset Code',
      text: `Your password reset code is: ${otp}. It will expire in 120 seconds.`,
      html: emailHtml,
    }).then(() => {
      mails.inc({ result: 'sent' });
      console.log('Password reset email sent');
    }).catch((mailErr: any) => {
      mails.inc({ result: 'failed' });
      console.error("Password reset mail error:", mailErr);
    });

    setTimeout(async () => {
      try {
        const checkUser = await prisma.user.findUnique({ where: { email } });
        if (checkUser && checkUser.otp === otp) {
          await prisma.user.update({
            where: { email },
            data: { otp: null, otpExpiresAt: null },
          });
          console.log('Password reset OTP auto-expired');
        }
      } catch (e) {
        console.error("Failed to auto-expire reset OTP", e);
      }
    }, 120 * 1000);

    res.json({ message: 'Password reset code sent to your email', email });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

// Route for verifying OTP for password reset
router.post('/verify-reset-otp', async (req, res) => {
  try {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    const { email, otp } = parsed.data;
    if (!(await mayGuessCode(req, email))) return res.status(429).json({ error: TOO_MANY });

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || user.otp !== otp) return res.status(400).json({ error: 'Invalid OTP' });
    if (!user.otpExpiresAt || user.otpExpiresAt < new Date()) {
      return res.status(400).json({ error: 'OTP expired' });
    }

    await codeAccepted(req, email);
    res.json({ message: 'OTP verified successfully', email, otp });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

// Route for resetting password
router.post('/reset-password', async (req, res) => {
  try {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    const { email, otp, password } = parsed.data;
    if (!(await mayGuessCode(req, email))) return res.status(429).json({ error: TOO_MANY });

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || user.otp !== otp) return res.status(400).json({ error: 'Invalid or expired OTP' });
    if (!user.otpExpiresAt || user.otpExpiresAt < new Date()) {
      return res.status(400).json({ error: 'OTP has expired' });
    }

    await codeAccepted(req, email);
    const hashedPassword = await bcrypt.hash(password, 10);

    const updatedUser = await prisma.user.update({
      where: { email },
      data: {
        password: hashedPassword,
        isVerified: true,
        // Ends every sign-in made with the old password. Whole seconds, like the time in a token.
        passwordChangedAt: new Date(Math.floor(Date.now() / 1000) * 1000),
        otp: null,
        otpExpiresAt: null,
      },
    });

    const token = signToken(updatedUser.id, fromWebsite(req));

    res.json({
      message: 'Password reset successfully',
      token,
      user: {
        id: updatedUser.id,
        email: updatedUser.email,
        fullName: updatedUser.fullName,
        role: updatedUser.role,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

const updateProfileSchema = z.object({
  firstName: z.string().trim().optional(),
  lastName: z.string().trim().optional(),
  fullName: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  address: z.string().trim().optional(),
  avatarUrl: z.string().trim().optional(),
  aadhaarNumber: z.string().trim().optional(),
  panNumber: z.string().trim().optional(),
});

// GET /api/auth/profile - Always return fresh user profile
router.get('/profile', authenticateToken, async (req: any, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json(ownProfile(user));
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

// POST /api/auth/switch-role - Switch between CUSTOMER and the approved partner roles
router.post('/switch-role', authenticateToken, async (req: any, res) => {
  try {
    const role = String(req.body.role || '').toUpperCase();
    if (role !== req.user.role) {
      if (role !== 'CUSTOMER' && !PARTNER_ROLES.includes(role as PartnerRole)) {
        return res.status(400).json({ error: 'Invalid role specified' });
      }
      // There is no way back to a staff role from here.
      if (isAdmin(req.user)) {
        return res.status(403).json({ error: 'Staff accounts cannot switch roles.' });
      }
      if (role !== 'CUSTOMER' && !(await holdsRole(req.user, role as PartnerRole))) {
        return res.status(403).json({ error: 'This role is not approved for your account. Please apply for it first.' });
      }
    }

    const updated = await prisma.user.update({ where: { id: req.user.id }, data: { role: role as any } });

    invalidateCache(`user:${req.user.id}`);
    res.json({ message: 'Role switched successfully', user: ownProfile(updated) });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

// PUT /api/auth/profile
router.put('/profile', authenticateToken, async (req: any, res) => {
  try {
    const userId = req.user.id;
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    // Auto-compute fullName if firstName and lastName are provided
    const { avatarUrl } = parsed.data;
    let { firstName, lastName } = parsed.data;
    const fullName = [firstName, lastName].filter(Boolean).join(' ') || parsed.data.fullName;
    // A new full name replaces both parts too, or older apps go on showing the old name.
    if (fullName && !firstName && !lastName) {
      const [first, ...rest] = fullName.split(/\s+/);
      [firstName, lastName] = [first, rest.join(' ')];
    }

    const before = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { avatarUrl: true } });
    const updated = await prisma.user.update({ where: { id: userId }, data: { ...parsed.data, firstName, lastName, fullName } });
    if (avatarUrl !== undefined) await handleImageReplacement(before.avatarUrl, avatarUrl);

    // Invalidate user cache on profile update
    invalidateCache(`user:${userId}`);

    res.json({ message: 'Profile updated successfully', user: ownProfile(updated) });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});
// DELETE /api/auth/role-account - Permanently deletes role profile, shop, products, services, vehicles, deals, and Cloudflare images
router.delete('/role-account', authenticateToken, async (req: any, res) => {
  try {
    const user: SignedInUser = req.user;
    const ownerId = user.id;
    const targetRole = String(req.body?.role || user.role) as PartnerRole;

    if (isAdmin(user)) {
      return res.status(403).json({ error: 'Super Admin account cannot be deleted via role removal.' });
    }
    if (!PARTNER_ROLES.includes(targetRole)) {
      return res.status(400).json({ error: 'Customer accounts do not have a specialized role to delete.' });
    }

    const open = await openPartnerWork(ownerId, { shop: targetRole === 'MERCHANT', driver: targetRole === 'TRANSPORT', worker: targetRole === 'MANUAL_SERVICE_PROVIDER' });
    if (open) return res.status(409).json({ error: open });

    // Only records that belong to this account. A matching name, phone or e-mail is no proof.
    const requests = await prisma.joinRequest.findMany({ where: { userId: ownerId, role: targetRole } });
    const shops = targetRole === 'MERCHANT' ? await prisma.shop.findMany({ where: { ownerId }, include: { products: true }, omit: PRIVATE }) : [];
    const services = targetRole === 'MANUAL_SERVICE_PROVIDER' ? await prisma.service.findMany({ where: { ownerId } }) : [];
    const digital = targetRole === 'DIGITAL_SERVICE_PROVIDER' ? await prisma.digitalServiceProvider.findMany({ where: { ownerId } }) : [];
    const drivers = targetRole === 'TRANSPORT' ? await prisma.transportProvider.findMany({ where: { userId: ownerId } }) : [];

    // Someone with two businesses keeps the offers of the other one.
    const hasOtherBusiness = await prisma.joinRequest.count({ where: { userId: ownerId, status: 'APPROVED', role: { not: targetRole } } });
    const names = [...requests.map((r) => r.shopName), ...shops.map((s) => s.name), ...services.map((s) => s.providerName), ...digital.map((d) => d.name)];
    const deals = targetRole === 'TRANSPORT' ? [] : await prisma.deal.findMany({
      where: { ownerId, ...(hasOtherBusiness ? { merchantName: { in: names, mode: 'insensitive' as const } } : {}) },
    });

    const products = shops.flatMap((s) => s.products);
    const ids = (rows: { id: string }[]) => ({ in: rows.map((r) => r.id) });

    // Orders and rides stay: they are the history of the customers too.
    const [updatedUser] = await prisma.$transaction([
      prisma.user.update({ where: { id: ownerId }, data: { role: 'CUSTOMER' } }),
      prisma.marketplaceItem.deleteMany({ where: { entity_id: ids([...shops, ...products, ...services, ...digital, ...drivers]) } }),
      prisma.deal.deleteMany({ where: { id: ids(deals) } }),
      prisma.shop.deleteMany({ where: { id: ids(shops) } }), // takes its products and their cart lines along
      prisma.service.deleteMany({ where: { id: ids(services) } }),
      ...(targetRole === 'MANUAL_SERVICE_PROVIDER' ? [prisma.workerProfile.deleteMany({ where: { userId: ownerId } })] : []),
      prisma.digitalServiceProvider.deleteMany({ where: { id: ids(digital) } }),
      prisma.transportProvider.deleteMany({ where: { id: ids(drivers) } }), // takes its vehicles along
      prisma.joinRequest.deleteMany({ where: { userId: ownerId, role: targetRole } }),
    ]);

    await deleteMultipleCloudflareImages([
      ...requests.flatMap((r) => [r.imageUrl, r.aadhaarPhoto, r.drivingLicensePhoto, r.foodLicencePhoto]),
      ...shops.flatMap((s) => [s.foodLicencePhoto, pendingOf(s)?.foodLicencePhoto]),
      ...drivers.flatMap((d) => [d.aadhaarPhoto, d.drivingLicensePhoto]),
      ...[...shops, ...products, ...services, ...digital, ...deals].map((r) => r.imageUrl),
    ]);

    invalidateCache();
    console.log(`[Role Account Deleted] User ${ownerId} deleted role ${targetRole}.`);

    res.json({
      success: true,
      message: `${targetRole} role account and all associated details have been permanently deleted.`,
      user: ownProfile(updatedUser),
      token: signToken(ownerId, fromWebsite(req)),
    });
  } catch (err: any) {
    console.error('Error deleting role account:', err);
    res.status(500).json({ error: err.message || 'Failed to delete role account' });
  }
});

// DELETE /api/auth/account - Permanently deletes the user and all their details
router.delete('/account', authenticateToken, async (req: any, res) => {
  try {
    const userId = req.user.id;
    const open = await openWork(userId);
    if (open) return res.status(409).json({ error: open });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const requests = await prisma.joinRequest.findMany({ where: { userId } });
    const drivers = await prisma.transportProvider.findMany({ where: { userId } });
    // Nobody could answer for these any more.
    const owned = { where: { ownerId: userId } };
    const [shops, services, digital, deals] = await Promise.all([
      prisma.shop.findMany({ ...owned, include: { products: true }, omit: PRIVATE }), prisma.service.findMany(owned),
      prisma.digitalServiceProvider.findMany(owned), prisma.deal.findMany(owned),
    ]);
    const listed = [...shops, ...shops.flatMap((s) => s.products), ...services, ...digital];

    await prisma.$transaction([
      // The driver stays for the passengers' ride history, without papers and out of the search.
      prisma.transportProvider.updateMany({
        where: { userId },
        data: { userId: null, isAvailable: false, drivingLicense: null, drivingLicensePhoto: null, aadhaarNumber: null, aadhaarPhoto: null },
      }),
      prisma.marketplaceItem.deleteMany({ where: { entity_id: { in: listed.map((r) => r.id) } } }),
      prisma.deal.deleteMany(owned),
      prisma.shop.deleteMany(owned), // takes its products and their cart lines along
      prisma.service.deleteMany(owned),
      prisma.digitalServiceProvider.deleteMany(owned),
      prisma.user.delete({ where: { id: userId } }),
    ]);

    await deleteMultipleCloudflareImages([
      user.avatarUrl,
      ...requests.flatMap((r) => [r.imageUrl, r.drivingLicensePhoto, r.aadhaarPhoto, r.foodLicencePhoto]),
      ...shops.flatMap((s) => [s.foodLicencePhoto, pendingOf(s)?.foodLicencePhoto]),
      ...drivers.flatMap((d) => [d.drivingLicensePhoto, d.aadhaarPhoto]),
      ...[...listed, ...deals].map((r) => r.imageUrl),
    ]);

    invalidateCache();
    console.log(`[Account Deleted] User ${userId} permanently removed.`);

    res.json({ message: 'Account permanently deleted successfully' });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to delete account' });
  }
});

export default router;
