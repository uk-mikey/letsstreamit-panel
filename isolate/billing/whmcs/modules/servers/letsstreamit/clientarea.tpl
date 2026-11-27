{*
 * LetsStreamIt product page (WHMCS).
 *
 * Vars come from letsstreamit_ClientArea(): $stationName, $panelUrl, $loginUrl,
 * $status, $listeners, $nowPlaying, $streamUrl, $message.
 *}
<div class="row">
    <div class="col-md-8">
        <h3>{$stationName}</h3>

        {if $message}
            <div class="alert alert-warning">{$message}</div>
        {/if}

        <p>
            <strong>Status:</strong>
            {if $status eq 'running'}
                <span class="label label-success">On air</span>
            {elseif $status eq 'suspended'}
                <span class="label label-warning">Suspended</span>
            {elseif $status eq 'terminated'}
                <span class="label label-danger">Terminated</span>
            {else}
                <span class="label label-default">{$status}</span>
            {/if}
            {if $listeners neq ''}
                &middot; {$listeners} listening
            {/if}
        </p>

        {if $nowPlaying}
            <p><strong>Now playing:</strong> {$nowPlaying}</p>
        {/if}

        <p class="text-muted">
            Manage your media library, playlists, schedule and live broadcasts in the radio panel.
        </p>

        {if $loginUrl}
            <p>
                <a class="btn btn-primary" href="{$loginUrl}" target="_blank" rel="noopener">
                    Open the radio panel
                </a>
                <span class="help-block">
                    This link signs you in once and expires after 30 minutes. Inside the panel you can
                    set a password of your own.
                </span>
            </p>
        {elseif $status neq 'terminated'}
            <p>
                <a class="btn btn-primary" href="{$panelUrl}/auth/sign-in" target="_blank" rel="noopener">
                    Sign in to the radio panel
                </a>
            </p>
        {/if}
    </div>

    <div class="col-md-4">
        <div class="panel panel-default">
            <div class="panel-heading">Listener links</div>
            <div class="panel-body">
                {if $streamUrl}
                    <p class="small text-muted">Stream (plays in any browser)</p>
                    <code class="small">{$streamUrl}</code>
                {else}
                    <p class="text-muted">No stream link yet — the station appears here once it is created.</p>
                {/if}
            </div>
        </div>
    </div>
</div>
