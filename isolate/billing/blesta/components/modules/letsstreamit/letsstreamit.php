<?php
/**
 * LetsStreamIt — Blesta 5.x module.
 *
 * Blesta drives the service lifecycle through the methods below; each one is a
 * thin call to the panel's provisioning API:
 *
 *   addService()           → create    (idempotent per service domain)
 *   suspendService()       → suspend   (stream stopped *and* locked)
 *   unsuspendService()     → unsuspend
 *   cancelService()        → terminate (station, media and runtime deleted)
 *   changeServicePackage() → change    (listeners, bitrate, AutoDJ)
 *   getClientServiceInfo() → info      (status, now-playing, stream link)
 *
 * Install: copy `letsstreamit` into `<blesta>/components/modules/`, then
 * Settings → Company → Modules → Available → Install. See README.md.
 *
 * Only the module's own business rules live here; the HTTP contract is in
 * LetsStreamItClient.php.
 */

class Letsstreamit extends Module
{
    public function __construct()
    {
        // Module metadata (name, row/group labels, the row key) — Blesta reads
        // this to build the "Add Panel" form and to label module rows.
        $this->loadConfig(dirname(__FILE__) . DS . 'config.json');

        // Input is used for validation and for reporting API errors.
        Loader::loadComponents($this, array('Input'));
    }

    /* ------------------------------------------------------- package fields */

    /**
     * Product-level settings: everything that describes *what is sold*, stored
     * as package meta and read back through `$package->meta`.
     */
    public function getPackageFields($package)
    {
        $fields = new ModuleFields();

        $plan = $fields->label('Plan code', 'plan_code');
        $plan->attach($fields->fieldText('plan_code', $this->metaValue($package, 'plan_code', 'growth'), array('id' => 'plan_code')));
        $fields->setField($plan);

        $engine = $fields->label('Engine', 'engine');
        $engine->attach($fields->fieldSelect('engine', array('icecast' => 'Icecast', 'shoutcast' => 'Shoutcast DNAS'), $this->metaValue($package, 'engine', 'icecast'), array('id' => 'engine')));
        $fields->setField($engine);

        $kind = $fields->label('Station type', 'kind');
        $kind->attach($fields->fieldSelect('kind', array('audio' => 'Audio', 'video' => 'Video (RTMP / OBS)'), $this->metaValue($package, 'kind', 'audio'), array('id' => 'kind')));
        $fields->setField($kind);

        $autodj = $fields->label('AutoDJ', 'autodj');
        $autodj->attach($fields->fieldCheckbox('autodj', '1', $this->metaValue($package, 'autodj', '1') === '1', array('id' => 'autodj')));
        $fields->setField($autodj);

        $delete = $fields->label('Delete the client account on cancel', 'delete_account');
        $delete->attach($fields->fieldCheckbox('delete_account', '1', $this->metaValue($package, 'delete_account', '0') === '1', array('id' => 'delete_account')));
        $fields->setField($delete);

        return $fields;
    }

    /* ------------------------------------------------------- service fields */

    /** Service fields a staff member fills in when adding a service by hand. */
    public function getAdminAddFields($package, $vars = null)
    {
        return $this->serviceFields($vars);
    }

    /** The same fields when editing an existing service. */
    public function getAdminEditFields($package, $vars = null)
    {
        return $this->serviceFields($vars);
    }

    /** Service fields the *customer* fills in when ordering. */
    public function getClientAddFields($package, $vars = null)
    {
        return $this->serviceFields($vars, true);
    }

    /**
     * The per-service fields. The domain doubles as the panel's external id, so
     * it is the only required one — everything else can come from the product.
     */
    private function serviceFields($vars, $client = false)
    {
        $fields = new ModuleFields();

        $domain = $fields->label('Station address / label', 'letsstreamit_domain');
        $domain->attach($fields->fieldText(
            'letsstreamit_domain',
            $this->varValue($vars, 'letsstreamit_domain', ''),
            array('id' => 'letsstreamit_domain', 'placeholder' => 'kiosk-fm.example.com')
        ));
        $fields->setField($domain);

        $name = $fields->label('Station name', 'letsstreamit_station_name');
        $name->attach($fields->fieldText(
            'letsstreamit_station_name',
            $this->varValue($vars, 'letsstreamit_station_name', ''),
            array('id' => 'letsstreamit_station_name', 'placeholder' => 'Kiosk FM')
        ));
        $fields->setField($name);

        if (!$client) {
            $plan = $fields->label('Plan override (optional)', 'letsstreamit_plan');
            $plan->attach($fields->fieldText(
                'letsstreamit_plan',
                $this->varValue($vars, 'letsstreamit_plan', ''),
                array('id' => 'letsstreamit_plan', 'placeholder' => 'leave blank to use the product plan')
            ));
            $fields->setField($plan);
        }

        return $fields;
    }

    /** The only rule that matters: without a domain there is no stable id. */
    public function validateService($package, array $vars = null)
    {
        $rules = array(
            'letsstreamit_domain' => array(
                'empty' => array(
                    'rule' => 'isEmpty',
                    'negate' => true,
                    'message' => 'Enter a station address — it identifies this service on the panel.',
                ),
            ),
        );
        $this->Input->setRules($rules);
        return $this->Input->validates($vars);
    }

    /* ------------------------------------------------------------- lifecycle */

    /**
     * Provision: create the client account on the panel and the station, then
     * store what the client area needs to show.
     */
    public function addService($package, array $vars = null, $parent_package = null, $parent_service = null, $status = 'pending')
    {
        if ($this->validateService($package, $vars) !== true) {
            return;
        }

        $row = $this->getModuleRow();
        $client = $this->client($row);
        if (is_string($client)) {
            $this->error($client);
            return;
        }

        $domain = $this->serviceKey($vars);
        $payload = array(
            'externalId' => $this->externalId($domain),
            'clientEmail' => $this->serviceEmail($vars),
            'clientName' => $this->serviceContact($vars),
            'stationName' => $this->stationName($vars, $domain),
            'domain' => $domain,
            'package' => $this->planCode($package, $vars),
            'engine' => $this->metaValue($package, 'engine', 'icecast'),
            'kind' => $this->metaValue($package, 'kind', 'audio'),
            'autodj' => $this->metaValue($package, 'autodj', '1') === '1',
        );

        $result = $client->create($payload);
        if (empty($result['ok'])) {
            $this->error($this->message($result));
            return;
        }

        $service = isset($result['service']) ? $result['service'] : array();
        $station = isset($service['station']) ? $service['station'] : array();

        // Returned to Blesta as the service's stored fields. The station's
        // *source* password is deliberately not among them: the one-time
        // sign-in link is how a client reaches the panel.
        return array(
            array('key' => 'letsstreamit_station_id', 'value' => isset($station['id']) ? $station['id'] : '', 'encrypted' => 0),
            array('key' => 'letsstreamit_station_name', 'value' => isset($station['name']) ? $station['name'] : $domain, 'encrypted' => 0),
            array('key' => 'letsstreamit_stream_url', 'value' => isset($station['streamUrl']) ? $station['streamUrl'] : '', 'encrypted' => 0),
            array('key' => 'letsstreamit_plan', 'value' => isset($service['package']) ? $service['package'] : '', 'encrypted' => 0),
        );
    }

    /** Re-apply the plan after an edit (a domain change is refused). */
    public function editService($package, $service, array $vars = array(), $parent_package = null, $parent_service = null)
    {
        $row = $this->getModuleRow();
        $client = $this->client($row);
        if (is_string($client)) {
            $this->error($client);
            return;
        }

        $id = $this->externalId($this->serviceName($service));
        $payload = array('package' => $this->planCode($package, $vars));

        $result = $client->change($id, $payload);
        if (empty($result['ok'])) {
            $this->error($this->message($result));
            return;
        }

        return array(
            array('key' => 'letsstreamit_plan', 'value' => isset($result['service']['package']) ? $result['service']['package'] : '', 'encrypted' => 0),
        );
    }

    public function suspendService($package, $service, $parent_package = null, $parent_service = null)
    {
        $client = $this->client($this->getModuleRow());
        if (is_string($client)) {
            $this->error($client);
            return;
        }
        $result = $client->suspend($this->externalId($this->serviceName($service)));
        if (empty($result['ok'])) {
            // Suspending something that is not on the panel is already satisfied.
            if (!isset($result['code']) || $result['code'] !== 'not_found') {
                $this->error($this->message($result));
            }
        }
        return null;
    }

    public function unsuspendService($package, $service, $parent_package = null, $parent_service = null)
    {
        $client = $this->client($this->getModuleRow());
        if (is_string($client)) {
            $this->error($client);
            return;
        }
        $result = $client->unsuspend($this->externalId($this->serviceName($service)));
        if (empty($result['ok'])) {
            $this->error($this->message($result));
        }
        return null;
    }

    /**
     * Cancel: delete the station. `delete_account` on the product decides
     * whether the panel account goes too (only when it owns nothing else).
     */
    public function cancelService($package, $service, $parent_package = null, $parent_service = null)
    {
        $client = $this->client($this->getModuleRow());
        if (is_string($client)) {
            $this->error($client);
            return;
        }
        $delete = $this->metaValue($package, 'delete_account', '0') === '1';
        $result = $client->terminate($this->externalId($this->serviceName($service)), $delete);
        if (empty($result['ok']) && (!isset($result['code']) || $result['code'] !== 'not_found')) {
            $this->error($this->message($result));
        }
        return null;
    }

    /** A plan change has to reach the panel, not just Blesta. */
    public function changeServicePackage($package_from, $package_to, $service, $parent_package = null, $parent_service = null)
    {
        $client = $this->client($this->getModuleRow());
        if (is_string($client)) {
            $this->error($client);
            return;
        }
        $payload = array('package' => $this->planCode($package_to, null));
        $result = $client->change($this->externalId($this->serviceName($service)), $payload);
        if (empty($result['ok'])) {
            $this->error($this->message($result));
            return;
        }
        return array(
            array('key' => 'letsstreamit_plan', 'value' => isset($result['service']['package']) ? $result['service']['package'] : '', 'encrypted' => 0),
        );
    }

    /* ------------------------------------------------------------ client UI */

    /**
     * The expandable "Service Information" box in the client area: status, what
     * is on air and the stream link.
     */
    public function getClientServiceInfo($service, $package)
    {
        $client = $this->client($this->getModuleRow());
        if (is_string($client)) {
            return array(array('label' => 'Panel', 'value' => $client));
        }
        $result = $client->info($this->externalId($this->serviceName($service)));
        if (empty($result['ok'])) {
            return array(array('label' => 'Panel', 'value' => $this->message($result)));
        }

        $station = isset($result['service']['station']) ? $result['service']['station'] : array();
        $now = isset($result['nowplaying']) && is_array($result['nowplaying']) ? $result['nowplaying'] : array();

        $rows = array(
            array('label' => 'Station', 'value' => isset($station['name']) ? $station['name'] : ''),
            array('label' => 'Status', 'value' => isset($result['service']['status']) ? $result['service']['status'] : ''),
            array('label' => 'Plan', 'value' => isset($result['service']['package']) ? $result['service']['package'] : ''),
        );
        if (!empty($station['streamUrl'])) {
            $rows[] = array('label' => 'Listen', 'value' => $station['streamUrl']);
        }
        if (!empty($now['title'])) {
            $rows[] = array('label' => 'Now playing', 'value' => $now['title']);
        }
        if (isset($now['listeners']) && $now['listeners'] !== null) {
            $rows[] = array('label' => 'Listeners', 'value' => (string) $now['listeners']);
        }
        return $rows;
    }

    /**
     * A "Manage" button in the client area that signs the customer into their
     * radio panel. Blesta renders whatever this returns next to the service.
     */
    public function getClientManagementContent($package, $service)
    {
        $client = $this->client($this->getModuleRow());
        if (is_string($client)) {
            return '';
        }
        $result = $client->sso($this->externalId($this->serviceName($service)));
        if (empty($result['ok']) || empty($result['sso']['url'])) {
            return '';
        }
        $url = htmlspecialchars((string) $result['sso']['url'], ENT_QUOTES, 'UTF-8');
        return '<a class="btn btn-primary" href="' . $url . '" target="_blank" rel="noopener">Open the radio panel</a>' .
            '<p class="text-muted small">This link signs you in once and expires after 30 minutes.</p>';
    }

    /* -------------------------------------------------------------- the row */

    /** Which meta field labels a module row in Blesta's lists. */
    public function moduleRowMetaKey()
    {
        return 'host';
    }

    /** The "Add Panel" form (host + provisioning key). */
    public function manageAddRow(array &$vars)
    {
        $this->view = new View('add_row', 'default');
        $this->view->base_uri = $this->base_uri;
        $this->view->setDefaultView('components' . DS . 'modules' . DS . 'letsstreamit' . DS);
        Loader::loadHelpers($this, array('Form', 'Html', 'Widget'));
        $this->view->set('vars', (object) $vars);
        return $this->view->fetch();
    }

    /** The same form when editing a panel; the key is masked, never echoed. */
    public function manageEditRow($module_row, array &$vars)
    {
        $this->view = new View('edit_row', 'default');
        $this->view->base_uri = $this->base_uri;
        $this->view->setDefaultView('components' . DS . 'modules' . DS . 'letsstreamit' . DS);
        if (empty($vars)) {
            $vars = $module_row->meta;
        }
        Loader::loadHelpers($this, array('Form', 'Html', 'Widget'));
        $this->view->set('vars', (object) $vars);
        return $this->view->fetch();
    }

    /**
     * Validate and store a panel row. The key is encrypted at rest by Blesta
     * (`encrypted => 1`), which is why the form never echoes it back.
     */
    public function addModuleRow(array &$vars)
    {
        $this->Input->setRules(array(
            'host' => array(
                'empty' => array(
                    'rule' => 'isEmpty',
                    'negate' => true,
                    'message' => 'Enter the panel URL, e.g. https://radio.example.com',
                ),
            ),
            'api_key' => array(
                'empty' => array(
                    'rule' => 'isEmpty',
                    'negate' => true,
                    'message' => 'Enter the provisioning key from the panel.',
                ),
            ),
        ));

        if (!$this->Input->validates($vars)) {
            return null;
        }

        $meta = array();
        foreach (array('host', 'api_key') as $key) {
            if (!isset($vars[$key])) {
                continue;
            }
            $meta[] = array(
                'key' => $key,
                'value' => $vars[$key],
                'encrypted' => $key === 'api_key' ? 1 : 0,
            );
        }
        return $meta;
    }

    /** Editing a row: '***' means "keep the stored key". */
    public function editModuleRow($module_row, array &$vars)
    {
        if (isset($vars['api_key']) && $vars['api_key'] === '***') {
            $vars['api_key'] = isset($module_row->meta->api_key) ? $module_row->meta->api_key : '';
        }
        return $this->addModuleRow($vars);
    }

    /* ---------------------------------------------------------------- helpers */

    /**
     * The API client for a module row, or a sentence explaining what is missing.
     * Returning a string keeps every caller's failure path identical.
     */
    private function client($module_row)
    {
        $host = is_object($module_row) && isset($module_row->meta->host) ? (string) $module_row->meta->host : '';
        $key = is_object($module_row) && isset($module_row->meta->api_key) ? (string) $module_row->meta->api_key : '';
        if ($host === '' && $key === '') {
            return 'No LetsStreamIt panel is configured — add one under Settings → Company → Modules → LetsStreamIt.';
        }
        $client = new LetsStreamIt_Blesta_Client($host, $key, 'blesta');
        $problem = $client->misconfigured();
        return $problem === null ? $client : $problem;
    }

    /** Package meta, with a default. `$package->meta` is Blesta's meta object. */
    private function metaValue($package, $key, $default)
    {
        if (is_object($package) && isset($package->meta) && isset($package->meta->{$key}) && $package->meta->{$key} !== '') {
            return (string) $package->meta->{$key};
        }
        return $default;
    }

    /** A field posted on the service form. */
    private function varValue($vars, $key, $default)
    {
        if (is_array($vars) && isset($vars[$key]) && $vars[$key] !== '') {
            return trim((string) $vars[$key]);
        }
        if (is_object($vars) && isset($vars->{$key}) && $vars->{$key} !== '') {
            return trim((string) $vars->{$key});
        }
        return $default;
    }

    /**
     * The identity of a service on the panel.
     *
     * Blesta assigns the service's database id *after* addService() returns, so
     * the service name — the station address, which is what `name_key` in
     * config.json points at — is the stable identifier both sides can compute.
     * Changing it later makes the panel see a different service, which the
     * README warns about.
     */
    private function serviceKey($vars)
    {
        $value = $this->varValue($vars, 'letsstreamit_domain', '');
        if ($value === '') {
            $value = $this->varValue($vars, 'letsstreamit_station_name', '');
        }
        return strtolower($value);
    }

    private function serviceName($service)
    {
        if (is_object($service) && isset($service->name)) {
            return strtolower((string) $service->name);
        }
        return '';
    }

    private function externalId($key)
    {
        return 'blesta-' . ($key !== '' ? $key : 'unknown');
    }

    private function serviceEmail($vars)
    {
        // Blesta passes the client's details alongside the service fields on the
        // admin path; on the client path the account is what we have.
        foreach (array('email', 'client_email') as $key) {
            $value = $this->varValue($vars, $key, '');
            if ($value !== '') {
                return $value;
            }
        }
        return '';
    }

    private function serviceContact($vars)
    {
        $first = $this->varValue($vars, 'first_name', '');
        $last = $this->varValue($vars, 'last_name', '');
        $name = trim($first . ' ' . $last);
        return $name !== '' ? $name : $this->serviceEmail($vars);
    }

    private function stationName($vars, $domain)
    {
        $name = $this->varValue($vars, 'letsstreamit_station_name', '');
        if ($name !== '') {
            return substr($name, 0, 60);
        }
        if ($domain !== '') {
            return substr($domain, 0, 60);
        }
        return 'Radio Station';
    }

    private function planCode($package, $vars)
    {
        $override = $this->varValue($vars, 'letsstreamit_plan', '');
        if ($override !== '') {
            return $override;
        }
        return $this->metaValue($package, 'plan_code', 'growth');
    }

    /** The sentence a customer or staff member should read. */
    private function message($result)
    {
        $message = isset($result['error']) ? (string) $result['error'] : 'The panel refused the request.';
        $hint = LetsStreamIt_Blesta_Client::codeHint(isset($result['code']) ? $result['code'] : '');
        return $hint !== '' ? $message . ' ' . $hint : $message;
    }

    /** Record an API failure where Blesta shows it, and in the module log. */
    private function error($message)
    {
        $this->Input->setErrors(array('api' => array('response' => $message)));
        if (isset($this->log)) {
            $this->log((string) $message, 'output', false);
        }
    }
}
