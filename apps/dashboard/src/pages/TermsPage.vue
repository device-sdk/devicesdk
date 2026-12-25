<template>
  <div class="terms">
    <div class="terms__box">
      <a class="terms__back" href="#" @click.prevent="goBack">
        <q-icon name="arrow_back" size="16px" />
        {{ auth.isAuthenticated ? 'Back to Dashboard' : 'Back to Login' }}
      </a>

      <div class="terms__content">
        <h1>Terms of Service</h1>
        <p class="last-updated">Last updated: {{ LAST_UPDATED }}</p>

        <section>
          <h2>1. Acceptance of Terms</h2>
          <p>
            By accessing or using DeviceSDK ("Service"), you agree to be bound by these Terms of Service. 
            If you do not agree to these terms, please do not use the Service.
          </p>
        </section>

        <section>
          <h2>2. Description of Service</h2>
          <p>
            DeviceSDK provides an IoT device management platform that allows users to manage projects, 
            deploy scripts to devices, and monitor device connectivity. The Service includes web-based 
            dashboards, APIs, and command-line tools.
          </p>
        </section>

        <section>
          <h2>3. User Accounts</h2>
          <p>
            You must create an account to use certain features of the Service. You are responsible for 
            maintaining the confidentiality of your account credentials and for all activities that occur 
            under your account.
          </p>
          <ul>
            <li>You must provide accurate and complete information when creating an account</li>
            <li>You must notify us immediately of any unauthorized use of your account</li>
            <li>You may not share your account credentials with others</li>
          </ul>
        </section>

        <section>
          <h2>4. Acceptable Use</h2>
          <p>You agree not to use the Service to:</p>
          <ul>
            <li>Violate any applicable laws or regulations</li>
            <li>Infringe on the intellectual property rights of others</li>
            <li>Transmit malicious code or interfere with the Service</li>
            <li>Attempt to gain unauthorized access to any part of the Service</li>
            <li>Use the Service for any illegal or unauthorized purpose</li>
          </ul>
        </section>

        <section>
          <h2>5. Data and Privacy</h2>
          <p>
            Your use of the Service is also governed by our Privacy Policy. By using the Service, 
            you consent to the collection and use of your information as described in our Privacy Policy.
          </p>
        </section>

        <section>
          <h2>6. API Usage</h2>
          <p>
            Access to the DeviceSDK API is subject to rate limits and usage quotas. Excessive use or 
            abuse of the API may result in temporary or permanent suspension of access.
          </p>
        </section>

        <section>
          <h2>7. Intellectual Property</h2>
          <p>
            The Service and its original content, features, and functionality are owned by DeviceSDK 
            and are protected by international copyright, trademark, and other intellectual property laws.
          </p>
        </section>

        <section>
          <h2>8. Termination</h2>
          <p>
            We may terminate or suspend your account and access to the Service immediately, without 
            prior notice, for conduct that we believe violates these Terms of Service or is harmful 
            to other users, us, or third parties.
          </p>
        </section>

        <section>
          <h2>9. Disclaimer of Warranties</h2>
          <p>
            The Service is provided "as is" and "as available" without warranties of any kind, either 
            express or implied. We do not guarantee that the Service will be uninterrupted, secure, 
            or error-free.
          </p>
        </section>

        <section>
          <h2>10. Limitation of Liability</h2>
          <p>
            In no event shall DeviceSDK be liable for any indirect, incidental, special, consequential, 
            or punitive damages arising out of or related to your use of the Service.
          </p>
        </section>

        <section>
          <h2>11. Changes to Terms</h2>
          <p>
            We reserve the right to modify these Terms of Service at any time. We will notify users 
            of any material changes by posting the updated terms on this page. Your continued use of 
            the Service after such changes constitutes acceptance of the new terms.
          </p>
        </section>

        <section>
          <h2>12. Contact</h2>
          <p>
            If you have any questions about these Terms of Service, please contact us at 
            <a href="mailto:support@devicesdk.com">support@devicesdk.com</a>.
          </p>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router';
import { useAuth } from '@/composables/useAuth';

const router = useRouter();
const auth = useAuth();

// Single maintained constant: bump this whenever the terms text changes.
const LAST_UPDATED = 'June 2026';

// Context-aware: signed-in users return to their dashboard instead of being
// dumped on the login screen; everyone else goes to login.
function goBack() {
  void router.push(auth.isAuthenticated ? '/projects' : '/login');
}
</script>

<style scoped lang="scss">
.terms {
  min-height: 100vh;
  padding: 48px 24px 96px;
  background: var(--bg);

  &__box {
    max-width: 680px;
    margin: 0 auto;
  }

  &__back {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 40px;
    color: var(--text-muted);

    &:hover {
      color: var(--text);
    }
  }
}

.terms__content {
  color: var(--text-muted);
  font-size: 15px;
  line-height: 26px;

  h1 {
    margin: 0;
    color: var(--text);
    font-size: 40px;
    font-weight: 600;
    line-height: 48px;
    letter-spacing: -0.05em;
  }

  .last-updated {
    margin: 8px 0 40px;
  }

  h2 {
    margin: 32px 0 8px;
    color: var(--text);
    font-size: 18px;
    font-weight: 600;
    line-height: 28px;
    letter-spacing: -0.02em;
  }

  ul {
    margin: 0;
    padding-left: 20px;
  }
}
</style>
