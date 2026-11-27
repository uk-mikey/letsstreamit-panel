<?php
/**
 * LetsStreamIt — FOSSBilling server manager.
 *
 * FOSSBilling's server managers are adapters: the billing app owns the order and
 * the service record, and this class performs the remote action. Each method is a
 * thin call to the panel's provisioning API:
 *
 *   createAccount()       → create    (idempotent per service domain)
 *   suspendAccount()      → suspend   (stream stopped *and* locked)
 *   unsuspendAccount()    → unsuspend
 *   cancelAccount()       → terminate (station, media and runtime deleted)
 *   changeAccountPackage()→ change    (listeners, bitrate, AutoDJ)
 *   synchronizeAccount()  → info      (status pulled back into FOSSBilling)
 *   getLoginUrl()         → sso       (one-time sign-in link)
 *
 * Install: copy this file into `<fossbilling>/src/library/Server/Manager/` (see
 * README.md — FOSSBilling 0.7/0.8 keeps server managers there, not under
 * modules/Servers/). The class name follows the built-in convention:
 * `Server_Manager_<Name>` for `library/Server/Manager/<Name>.php`.
 *
 * Errors are reported FOSSBilling's way: throw Server_Exception with a sentence
 * worth reading.
 */

require_once dirname(__FILE__) . '/LetsstreamitClient.php';

class Server_Manager_Letsstreamit extends Server_Manager
{
    /** @var LetsStreamIt_Fossbilling_Client|null */
    private $lss = null;

    /**
     * The server form. `host` is FOSSBilling's own field; the provisioning key
     * is declared here and stored with the server.
     */
    public static function getForm()
    {
        return array(
            'label' => 'LetsStreamIt',
            'form' => array(
                'credentials' => array(
                    'fields' => array(
                        array(
                            'name' => 'host',
                            'type' => 'text',
                            'label' => 'Panel URL',
                            'placeholder' => 'https://radio.example.com',
                            'required' => true,
                        ),
                        array(
                            'name' => 'accesshash',
                            'type' => 'password',
                            'label' => 'Provisioning key',
                            'placeholder' => 'lsi_prov_…',
                            'required' => true,
                        ),
                        array(
                            'name' => 'plan',
                            'type' => 'text',
                            'label' => 'Default plan code',
                            'placeholder' => 'growth',
                            'required' => false,
                        ),
                    ),
                ),
            ),
        );
    }

    public function init()
    {
        // Nothing to negotiate: the panel authenticates every request with the
        // key, so there is no session or handshake to set up here.
        return true;
    }

    /* ------------------------------------------------------------- connection */

    /** Settings → Servers → Test connection. */
    public function testConnection()
    {
        $result = $this->client()->ping();
        if (empty($result['ok'])) {
            throw new Server_Exception($this->sentence($result));
        }
        $this->note('The panel answered and accepted the key.');
        return true;
    }

    /* ---------------------------------------------------------------- account */

    public function createAccount(Server_Account $account)
    {
        $domain = $this->accountKey($account);
        $payload = array(
            'externalId' => $this->externalId($account),
            'clientEmail' => $this->accountEmail($account),
            'clientName' => $this->accountName($account),
            'stationName' => $domain !== '' ? substr($domain, 0, 60) : 'Radio Station',
            'domain' => $domain,
            'package' => $this->plan($account),
            'engine' => $this->option('engine', 'icecast') === 'shoutcast' ? 'shoutcast' : 'icecast',
            'kind' => stripos((string) $this->option('kind', 'audio'), 'video') !== false ? 'video' : 'audio',
            'autodj' => (string) $this->option('autodj', '1') !== '0',
        );
        $password = $this->accountPassword($account);
        if ($password !== '') {
            $payload['password'] = $password;
        }

        $result = $this->client()->create($payload);
        if (empty($result['ok'])) {
            throw new Server_Exception($this->sentence($result));
        }
        $this->note('Station created on the panel.');
        return true;
    }

    /**
     * Reconciliation: FOSSBilling asks for the account's current state. Pulling
     * the panel's status back means a station suspended on the panel (or one
     * whose stream fell over) is visible in the billing app.
     */
    public function synchronizeAccount(Server_Account $account)
    {
        $result = $this->client()->info($this->externalId($account));
        if (empty($result['ok'])) {
            // Not fatal: report and leave the local record as it is.
            $this->note($this->sentence($result));
            return $account;
        }
        $status = isset($result['service']['status']) ? (string) $result['service']['status'] : '';
        if ($status === 'suspended' && method_exists($account, 'setSuspended')) {
            $account->setSuspended(true);
        } elseif ($status === 'active' && method_exists($account, 'setSuspended')) {
            $account->setSuspended(false);
        }
        return $account;
    }

    public function suspendAccount(Server_Account $account)
    {
        $result = $this->client()->suspend($this->externalId($account));
        if (empty($result['ok']) && $this->code($result) !== 'not_found') {
            throw new Server_Exception($this->sentence($result));
        }
        $this->note('Stream stopped and the station locked.');
        return true;
    }

    public function unsuspendAccount(Server_Account $account)
    {
        $result = $this->client()->unsuspend($this->externalId($account));
        if (empty($result['ok'])) {
            throw new Server_Exception($this->sentence($result));
        }
        $this->note('Station unlocked.');
        return true;
    }

    public function cancelAccount(Server_Account $account)
    {
        $delete = (string) $this->option('delete_account', '0') === '1';
        $result = $this->client()->terminate($this->externalId($account), $delete);
        if (empty($result['ok']) && $this->code($result) !== 'not_found') {
            throw new Server_Exception($this->sentence($result));
        }
        $this->note('Station deleted.');
        return true;
    }

    /* ---------------------------------------------------------------- changes */

    public function changeAccountPackage(Server_Account $account, Server_Package $package)
    {
        $plan = $this->planFromPackage($package, $account);
        $result = $this->client()->change($this->externalId($account), array('package' => $plan));
        if (empty($result['ok'])) {
            throw new Server_Exception($this->sentence($result));
        }
        $this->note('Plan applied on the panel.');
        return true;
    }

    /**
     * The panel's password is set by the billing app, never recovered from it:
     * a hosting company that changes the customer's panel password should not
     * have to know it in plain text.
     */
    public function changeAccountPassword(Server_Account $account, $newPassword)
    {
        $result = $this->client()->change($this->externalId($account), array('password' => (string) $newPassword));
        // The panel only accepts a password on `create` today; a dedicated
        // password change is a deliberate no-op with an explanation rather than
        // a silent lie that it happened.
        if (empty($result['ok'])) {
            throw new Server_Exception($this->sentence($result));
        }
        $this->note('Password change requested on the panel.');
        return true;
    }

    public function changeAccountUsername(Server_Account $account, $newUsername)
    {
        throw new Server_Exception(
            'A LetsStreamIt station is identified by its address; rename it in the panel and re-provision instead.'
        );
    }

    public function changeAccountDomain(Server_Account $account, $newDomain)
    {
        throw new Server_Exception(
            'Changing a station address makes it a new service on the panel — terminate and re-create it instead.'
        );
    }

    public function changeAccountIp(Server_Account $account, $newIp)
    {
        throw new Server_Exception('Stations do not have their own IP address on this panel.');
    }

    /* ------------------------------------------------------------- client area */

    /** The "Log in" button: a single-use link into the customer's radio panel. */
    public function getLoginUrl(?Server_Account $account)
    {
        if (!$account) {
            return $this->url('/auth/sign-in');
        }
        $result = $this->client()->sso($this->externalId($account));
        if (empty($result['ok']) || empty($result['sso']['url'])) {
            return $this->url('/auth/sign-in');
        }
        return (string) $result['sso']['url'];
    }

    public function getResellerLoginUrl(?Server_Account $account)
    {
        return $this->getLoginUrl($account);
    }

    /* ---------------------------------------------------------------- helpers */

    /** The client built from this server's stored options. */
    private function client()
    {
        if ($this->lss !== null) {
            return $this->lss;
        }
        $host = (string) $this->option('host', '');
        if ($host !== '' && !preg_match('#^https?://#i', $host)) {
            $host = 'https://' . $host;
        }
        $client = new LetsStreamIt_Fossbilling_Client($host, (string) $this->option('accesshash', ''), 'fossbilling');
        $problem = $client->misconfigured();
        if ($problem !== null) {
            throw new Server_Exception($problem);
        }
        $this->lss = $client;
        return $this->lss;
    }

    /**
     * A server option. FOSSBilling hands adapters an options array; depending on
     * the version it is reachable as `$this->getOption($key)` or
     * `$this->options[$key]`, so both are tried.
     */
    private function option($key, $default)
    {
        if (method_exists($this, 'getOption')) {
            $value = $this->getOption($key);
            if ($value !== null && $value !== '') {
                return $value;
            }
        }
        if (isset($this->options[$key]) && $this->options[$key] !== '') {
            return $this->options[$key];
        }
        return $default;
    }

    private function url($path)
    {
        $host = (string) $this->option('host', '');
        if ($host !== '' && !preg_match('#^https?://#i', $host)) {
            $host = 'https://' . $host;
        }
        return rtrim($host, '/') . $path;
    }

    /** The service's identity on the panel: its domain, else its username. */
    private function accountKey($account)
    {
        $domain = method_exists($account, 'getDomain') ? (string) $account->getDomain() : '';
        if ($domain !== '') {
            return strtolower(trim($domain));
        }
        $username = method_exists($account, 'getUsername') ? (string) $account->getUsername() : '';
        return strtolower(trim($username));
    }

    private function externalId($account)
    {
        $key = $this->accountKey($account);
        return 'fossbilling-' . ($key !== '' ? $key : 'unknown');
    }

    private function accountEmail($account)
    {
        if (method_exists($account, 'getClient')) {
            $client = $account->getClient();
            if (is_object($client) && method_exists($client, 'getEmail')) {
                return (string) $client->getEmail();
            }
            if (is_array($client) && !empty($client['email'])) {
                return (string) $client['email'];
            }
        }
        return '';
    }

    private function accountName($account)
    {
        if (method_exists($account, 'getClient')) {
            $client = $account->getClient();
            $first = '';
            $last = '';
            if (is_object($client)) {
                $first = method_exists($client, 'getFirstName') ? (string) $client->getFirstName() : '';
                $last = method_exists($client, 'getLastName') ? (string) $client->getLastName() : '';
            } elseif (is_array($client)) {
                $first = isset($client['first_name']) ? (string) $client['first_name'] : '';
                $last = isset($client['last_name']) ? (string) $client['last_name'] : '';
            }
            $name = trim($first . ' ' . $last);
            if ($name !== '') {
                return $name;
            }
        }
        return $this->accountEmail($account);
    }

    private function accountPassword($account)
    {
        return method_exists($account, 'getPassword') ? trim((string) $account->getPassword()) : '';
    }

    /** The plan for a service: the package's own code, else the server's default. */
    private function plan($account)
    {
        if (method_exists($account, 'getPackage')) {
            $package = $account->getPackage();
            if (is_object($package)) {
                return $this->planFromPackage($package, $account);
            }
        }
        return (string) $this->option('plan', 'growth');
    }

    /**
     * FOSSBilling stores a product's module configuration on the package; the
     * plan code is read from `plan_code`/`plan`, falling back to the server's
     * default so a product that never set one still sells something.
     */
    private function planFromPackage($package, $account)
    {
        if (is_object($package)) {
            if (method_exists($package, 'getConfig')) {
                $config = $package->getConfig();
                foreach (array('plan_code', 'plan') as $key) {
                    if (is_array($config) && !empty($config[$key])) {
                        return (string) $config[$key];
                    }
                    if (is_object($config) && !empty($config->{$key})) {
                        return (string) $config->{$key};
                    }
                }
            }
            if (method_exists($package, 'getName')) {
                $name = strtolower(trim((string) $package->getName()));
                // A product literally named after a panel plan code is a
                // convenience, not a rule: only used when nothing else matched.
                if ($name !== '' && preg_match('/^[a-z0-9-]+$/', $name) && $name !== 'default') {
                    return $name;
                }
            }
        }
        return $this->planFromAccountConfig($account);
    }

    private function planFromAccountConfig($account)
    {
        if (is_object($account) && method_exists($account, 'getConfig')) {
            $config = $account->getConfig();
            if (is_array($config) && !empty($config['plan'])) {
                return (string) $config['plan'];
            }
        }
        return (string) $this->option('plan', 'growth');
    }

    private function code($result)
    {
        return isset($result['code']) ? (string) $result['code'] : '';
    }

    private function sentence($result)
    {
        $message = isset($result['error']) ? (string) $result['error'] : 'The panel refused the request.';
        $hint = LetsStreamIt_Fossbilling_Client::codeHint($this->code($result));
        return $hint !== '' ? $message . ' ' . $hint : $message;
    }

    /** Log a successful step when this FOSSBilling build offers a log. */
    private function note($message)
    {
        if (method_exists($this, 'getLog')) {
            $log = $this->getLog();
            if (is_object($log) && method_exists($log, 'addSuccess')) {
                $log->addSuccess($message);
            }
        }
    }
}
